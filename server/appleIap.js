// ═══════════════════════════════════════════════════════════════════════════════
// In-app purchases on iPhone — server/appleIap.js
//
// Inside the iOS app, BOQ credits and the MAX packages are sold through
// Apple's in-app purchase (App Store rule 3.1.1), never through Stripe. This
// module turns an Apple transaction into what the builder paid for:
//
//   BOQ credit packs   consumables — credits added to users.free_credits,
//                      exactly as a Stripe pack adds them, once per transaction
//   MAX packages       auto-renewable subscriptions in one group ("AI QS MAX")
//                      — written onto the same plan columns a Stripe
//                      subscription uses (maxPlans.activate), with
//                      max_subscription_id = 'apple:' + originalTransactionId
//
// Two ways a transaction arrives, both signed by Apple and checked by
// appleJws.verifyJws before anything is trusted:
//
//   the app      after a purchase, a restore, or on launch for anything not
//                yet finished: POST /api/apple/purchase | /restore
//   Apple        App Store Server Notifications V2: renewals, cancellations,
//                billing problems, refunds, expiry — POST /api/apple/notifications
//
// Whichever comes first does the work; the other finds the transaction
// already recorded (apple_transactions) and does nothing. Who it belongs to:
// the account that first bought that subscription (original transaction), or
// the account named by appAccountToken (a UUID the app passes StoreKit at
// purchase, users.apple_account_token), or — only for a transaction that names
// no account — whoever is signed in.
//
// Environment:
//   APPLE_BUNDLE_ID          the app's bundle id (uk.co.theaiqs.portal)
//   APPLE_PRODUCT_PREFIX     product ids are <prefix>.boq5, <prefix>.max.monthly…
//                            (defaults to the bundle id)
//   APPLE_ALLOW_SANDBOX      '0' refuses sandbox purchases. On by default: App
//                            Review and TestFlight buy in the sandbox, and the
//                            app is rejected if their purchase does nothing.
// ═══════════════════════════════════════════════════════════════════════════════

const crypto = require('crypto');
const { verifyJws } = require('./appleJws');
const plans = require('./maxPlans');

let _db = null;
function db() { if (!_db) _db = require('./database'); return _db; }

function bundleId() { return String(process.env.APPLE_BUNDLE_ID || 'uk.co.theaiqs.portal').trim(); }
function prefix() { return String(process.env.APPLE_PRODUCT_PREFIX || bundleId()).trim().replace(/\.+$/, ''); }
function sandboxAllowed() { return String(process.env.APPLE_ALLOW_SANDBOX || '1').trim() !== '0'; }

// ── The catalogue ────────────────────────────────────────────────────────────
// The app asks for this and then asks StoreKit for the same ids, so the server
// is the one place the ids live. Prices come from the App Store (localised to
// the buyer's country), never from here.
const PACKS = [1, 5, 10, 20];
const SUBS = [
  { suffix: 'max.monthly', plan: 'max', interval: 'month' },
  { suffix: 'max.yearly', plan: 'max', interval: 'year' },
  { suffix: 'maxvis.monthly', plan: 'max_visualiser', interval: 'month' },
  { suffix: 'maxvis.yearly', plan: 'max_visualiser', interval: 'year' },
];
const SUBSCRIPTION_GROUP = 'AI QS MAX';

function products() {
  const p = prefix();
  const out = {};
  for (const n of PACKS) {
    out[p + '.boq' + n] = { id: p + '.boq' + n, kind: 'credits', credits: n, name: n === 1 ? '1 BOQ credit' : n + ' BOQ credits' };
  }
  for (const s of SUBS) {
    out[p + '.' + s.suffix] = { id: p + '.' + s.suffix, kind: 'subscription', plan: s.plan, interval: s.interval, name: plans.PLANS[s.plan].name + (s.interval === 'year' ? ' (yearly)' : ' (monthly)') };
  }
  return out;
}
function product(id) { return products()[id] || null; }
function catalogue() {
  const all = Object.values(products());
  return {
    packs: all.filter((p) => p.kind === 'credits'),
    subscriptions: all.filter((p) => p.kind === 'subscription'),
    subscription_group: SUBSCRIPTION_GROUP,
  };
}

// ── Accounts ─────────────────────────────────────────────────────────────────
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The UUID this account buys with. Most account ids already are one; older or
// imported ids get a random UUID, stored, so it always maps back.
function accountToken(user) {
  const row = db().prepare('SELECT id, apple_account_token FROM users WHERE id = ?').get(user.id);
  if (!row) return null;
  if (row.apple_account_token) return row.apple_account_token;
  let token = UUID.test(String(row.id)) ? String(row.id).toLowerCase() : crypto.randomUUID();
  if (db().prepare('SELECT 1 FROM users WHERE apple_account_token = ?').get(token)) token = crypto.randomUUID();
  db().prepare('UPDATE users SET apple_account_token = ? WHERE id = ? AND apple_account_token IS NULL').run(token, row.id);
  return db().prepare('SELECT apple_account_token FROM users WHERE id = ?').get(row.id).apple_account_token;
}
function userById(id) { return id ? db().prepare('SELECT * FROM users WHERE id = ?').get(id) || null : null; }
function userForToken(token) {
  if (!token || !UUID.test(String(token))) return null;
  const t = String(token).toLowerCase();
  // A UUID account id is its own token, stored or not yet.
  return db().prepare('SELECT * FROM users WHERE apple_account_token = ?').get(t)
    || db().prepare('SELECT * FROM users WHERE LOWER(id) = ? AND apple_account_token IS NULL').get(t)
    || null;
}
function maskEmail(email) {
  const [name, domain] = String(email || '').split('@');
  if (!domain) return 'another account';
  return (name.slice(0, 1) || '') + '•••@' + domain;
}

// ── Checking what arrived ────────────────────────────────────────────────────
class AppleError extends Error {
  constructor(message, status = 400, code = 'APPLE_INVALID') { super(message); this.status = status; this.code = code; }
}

// A signed transaction from the app or inside a notification: genuine, for
// this app, for a product we sell, and from an environment we accept.
function verifyTransaction(signed, opts = {}) {
  let tx;
  try { tx = verifyJws(signed, opts); } catch (e) { throw new AppleError('That purchase could not be verified with Apple (' + e.message + ').', 400, 'APPLE_UNVERIFIED'); }
  if (tx.bundleId !== bundleId()) throw new AppleError('That purchase is for a different app.', 400, 'APPLE_WRONG_APP');
  if (tx.environment === 'Sandbox' && !sandboxAllowed()) throw new AppleError('Sandbox purchases are switched off.', 400, 'APPLE_SANDBOX_OFF');
  const p = product(tx.productId);
  if (!p) throw new AppleError('That is not something AI QS sells (' + tx.productId + ').', 400, 'APPLE_UNKNOWN_PRODUCT');
  return { tx, product: p };
}
function verifyRenewal(signed, opts = {}) {
  if (!signed) return null;
  try { return verifyJws(signed, opts); } catch (e) { console.warn('[Apple IAP] renewal info did not verify:', e.message); return null; }
}

const isoMs = (ms) => { const n = Number(ms); return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : null; };
const ms = (iso) => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? t : 0; };

function priceText(tx) {
  const price = Number(tx.price);
  if (!Number.isFinite(price) || price <= 0 || !tx.currency) return null;
  try { return new Intl.NumberFormat('en-GB', { style: 'currency', currency: tx.currency }).format(price / 1000); } catch (e) { return null; }
}

// ── Telling people ───────────────────────────────────────────────────────────
function notifyAdmin(n) {
  try { const { notifyAdmin: bell } = require('./routes'); if (typeof bell === 'function') bell(n); } catch (e) { /* notification only */ }
}
function mailAdmin(subject, paragraphs) {
  try {
    const mailer = require('./mailer');
    const { ADMIN_EMAIL } = require('./creditNotifications');
    mailer.sendMail({ platform: true, type: 'apple_purchase_admin', to: ADMIN_EMAIL, subject, heading: subject, paragraphs }).catch(() => {});
  } catch (e) { /* notification only */ }
}
function logActivity(user, eventType, text) {
  try { require('./activityRoutes').logActivity({ event_type: eventType, title: (user.full_name || user.email) + ' — ' + text, user_id: user.id, user_name: user.full_name, user_email: user.email }); } catch (e) { /* audit only */ }
}
const sandboxTag = (tx) => (tx.environment === 'Sandbox' ? ' [sandbox]' : '');

// ── Recording ────────────────────────────────────────────────────────────────
function recorded(transactionId) {
  return db().prepare('SELECT * FROM apple_transactions WHERE transaction_id = ?').get(String(transactionId)) || null;
}
function record(tx, user, p, credits) {
  db().prepare(`INSERT OR IGNORE INTO apple_transactions
    (transaction_id, original_transaction_id, user_id, product_id, kind, credits, plan, interval, environment, price_milli, currency, purchase_date, expires_date, revoked_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    String(tx.transactionId), String(tx.originalTransactionId || tx.transactionId), user.id, p.id, p.kind,
    credits || 0, p.plan || null, p.interval || null, tx.environment || null,
    Number.isFinite(Number(tx.price)) ? Number(tx.price) : null, tx.currency || null,
    isoMs(tx.purchaseDate), isoMs(tx.expiresDate), isoMs(tx.revocationDate),
  );
}

// Who a transaction belongs to. `current` is the signed-in account (from the
// app), or null (a notification).
function ownerOf(tx, current) {
  const first = db().prepare('SELECT user_id FROM apple_transactions WHERE original_transaction_id = ? ORDER BY purchase_date, created_at LIMIT 1')
    .get(String(tx.originalTransactionId || tx.transactionId));
  if (first) { const u = userById(first.user_id); if (u) return { user: u, via: 'history' }; }
  const byToken = userForToken(tx.appAccountToken);
  if (byToken) return { user: byToken, via: 'token' };
  if (current) return { user: userById(current.id) || current, via: 'session' };
  return { user: null, via: null };
}

// ── BOQ credits ──────────────────────────────────────────────────────────────
function grantCredits(tx, user, p, source) {
  const credits = p.credits * Math.max(1, parseInt(tx.quantity, 10) || 1);
  const { v4: uuidv4 } = require('uuid');
  let granted = false;
  db().transaction(() => {
    if (recorded(tx.transactionId)) return;
    record(tx, user, p, credits);
    db().prepare('INSERT INTO usage_log (id, user_id, action, detail) VALUES (?, ?, ?, ?)')
      .run('ul_' + uuidv4().slice(0, 8), user.id, 'doc_paid', 'Apple transaction ' + tx.transactionId);
    db().prepare('UPDATE users SET free_credits = COALESCE(free_credits, 0) + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(credits, user.id);
    granted = true;
  })();
  if (!granted) return { state: 'already', credits: 0 };
  console.log(`[Apple IAP] ${credits} BOQ credit(s) to ${user.email} (transaction ${tx.transactionId}, via ${source})${sandboxTag(tx)}`);
  referralPayment(tx, user, { kind: 'pack', credits });

  const paid = priceText(tx);
  const name = credits === 1 ? 'BOQ Credit Pack (1 credit)' : `BOQ Credit Pack (${credits} credits)`;
  if (tx.environment !== 'Sandbox') {
    try {
      require('./stripe-webhook').sendPurchaseEmail({
        email: user.email, name: user.full_name, packageName: name,
        detailLines: [`${credits} BOQ credit${credits === 1 ? '' : 's'} added to your account — ready to use straight away.`]
          .concat(paid ? [`Paid through the App Store: ${paid}`] : ['Paid through the App Store.']),
      });
    } catch (e) { /* email only */ }
  }
  let balance = null;
  try { balance = require('./boqCredits').getBoqBalance(user.id).total; } catch (e) { balance = null; }
  notifyAdmin({ type: 'apple_purchase', title: `App Store: ${name}${sandboxTag(tx)}`, detail: `${user.email}${paid ? ' — ' + paid : ''}`, icon: 'credit-card' });
  mailAdmin(`${paid || 'App Store'} BOQ pack bought in the iPhone app — ${user.email} (+${credits} credit${credits === 1 ? '' : 's'})${sandboxTag(tx)}`, [
    `${user.email} bought ${name} through the App Store${paid ? ' for ' + paid : ''}. The credits are on their account.`,
    balance === Infinity ? 'They are on an unlimited plan, so the credits are held in reserve.' : balance != null ? `Their balance is now ${balance}.` : '',
    'Apple pays this out with your App Store proceeds, less Apple\'s commission — it will not appear in Stripe.',
    `Apple transaction: ${tx.transactionId}${tx.environment === 'Sandbox' ? ' (sandbox — a test purchase, no money taken)' : ''}`,
  ].filter(Boolean));
  logActivity(user, 'apple_purchase', `${name} bought in the iPhone app`);
  return { state: 'granted', credits };
}

// A paying App Store purchase counts for whoever referred the buyer. Sandbox
// (test and App Review) purchases never do.
function referralPayment(tx, user, what) {
  if (tx.environment === 'Sandbox') return;
  const referrals = require('./referrals');
  const amount = Number(tx.price) > 0 ? Math.round(Number(tx.price) / 10) : 0;
  referrals.quietly('App Store', () => referrals.recordPayment({
    userId: user.id, ref: 'apple:' + tx.transactionId, refundRef: 'apple:' + tx.transactionId,
    kind: what.kind, credits: what.credits, plan: what.plan, interval: what.interval,
    amountPence: amount, currency: tx.currency, source: 'apple', paidAt: isoMs(tx.purchaseDate),
  }));
}
function referralRefund(tx) {
  const referrals = require('./referrals');
  referrals.quietly('App Store refund', () => referrals.voidPayment({ ref: 'apple:' + tx.transactionId }, { reason: 'refunded by Apple' }));
}

// A refunded pack: take the credits back (never below zero), once.
function refundCredits(tx) {
  referralRefund(tx);
  const row = recorded(tx.transactionId);
  if (!row || row.kind !== 'credits' || row.refunded_credits > 0) return { state: row ? 'already' : 'unknown' };
  const user = userById(row.user_id);
  if (!user) return { state: 'unknown' };
  const take = Math.min(row.credits, Math.max(0, user.free_credits || 0));
  db().transaction(() => {
    db().prepare('UPDATE apple_transactions SET refunded_credits = ?, revoked_at = COALESCE(?, revoked_at, CURRENT_TIMESTAMP) WHERE transaction_id = ?').run(row.credits, isoMs(tx.revocationDate), row.transaction_id);
    db().prepare('UPDATE users SET free_credits = MAX(0, COALESCE(free_credits, 0) - ?), updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(row.credits, user.id);
  })();
  const short = row.credits - take;
  notifyAdmin({ type: 'apple_refund', title: `App Store refund: ${row.credits} BOQ credit(s)${sandboxTag(tx)}`, detail: user.email, icon: 'credit-card' });
  mailAdmin(`Apple refunded a BOQ pack — ${user.email} (−${row.credits} credit${row.credits === 1 ? '' : 's'})${sandboxTag(tx)}`, [
    `Apple refunded ${user.email}'s purchase of ${row.credits} BOQ credit${row.credits === 1 ? '' : 's'} (transaction ${row.transaction_id}).`,
    short > 0
      ? `${take} credit${take === 1 ? ' was' : 's were'} taken back; ${short} had already been used on jobs, so their balance is now 0.`
      : `The ${row.credits} credit${row.credits === 1 ? ' has' : 's have'} been taken back off their balance.`,
  ]);
  logActivity(user, 'apple_refund', `App Store refund — ${row.credits} BOQ credit(s) taken back`);
  return { state: 'refunded', credits: row.credits, short };
}

// Apple reversed a refund it had given: the credits go back on.
function reverseRefund(tx) {
  const row = recorded(tx.transactionId);
  if (!row || row.kind !== 'credits' || !(row.refunded_credits > 0)) return { state: 'unchanged' };
  db().transaction(() => {
    db().prepare('UPDATE apple_transactions SET refunded_credits = 0, revoked_at = NULL WHERE transaction_id = ?').run(row.transaction_id);
    db().prepare('UPDATE users SET free_credits = COALESCE(free_credits, 0) + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(row.refunded_credits, row.user_id);
  })();
  return { state: 'restored', credits: row.refunded_credits };
}

// ── MAX subscriptions ────────────────────────────────────────────────────────
const subId = (tx) => 'apple:' + String(tx.originalTransactionId || tx.transactionId);

// Bring the account's plan in step with one subscription transaction.
//   ctx.renewal   Apple's renewal info for it, when a notification carries it
//                 (autoRenewStatus 0 = cancelled, ends at expiresDate;
//                 gracePeriodExpiresDate = still on while Apple retries a card)
//   ctx.ended     the status to leave on the row when it has ended
function applySubscription(tx, user, p, ctx = {}) {
  const now = ctx.now || Date.now();
  const id = subId(tx);
  const isNew = !recorded(tx.transactionId);
  record(tx, user, p, 0);
  if (!isNew && tx.revocationDate) db().prepare('UPDATE apple_transactions SET revoked_at = ? WHERE transaction_id = ?').run(isoMs(tx.revocationDate), String(tx.transactionId));
  user = userById(user.id) || user;
  const holds = user.max_subscription_id === id;

  // An upgrade (MAX → MAX + Visualiser) replaces the old transaction with a
  // new one at once; the old one is marked upgraded and says nothing.
  if (tx.isUpgraded) return { state: 'superseded' };
  // An older transaction of this subscription than one already seen (the app
  // re-sending last month's) must not wind the plan back.
  const newer = db().prepare('SELECT 1 FROM apple_transactions WHERE original_transaction_id = ? AND transaction_id != ? AND purchase_date > ? AND revoked_at IS NULL LIMIT 1')
    .get(String(tx.originalTransactionId || tx.transactionId), String(tx.transactionId), isoMs(tx.purchaseDate) || '');
  if (newer && !tx.revocationDate) return { state: 'superseded' };

  const end = (status, why) => {
    if (holds && plans.isSubscribed(user)) {
      plans.deactivate(user, status);
      logActivity(user, 'max_plan_ended', `MAX package ended (${why}, App Store)`);
      return { state: 'ended', why };
    }
    return { state: why };
  };
  if (tx.revocationDate) { referralRefund(tx); return end('canceled', 'refunded'); }

  const grace = Number(ctx.renewal && ctx.renewal.gracePeriodExpiresDate) || 0;
  const expires = Number(tx.expiresDate) || 0;
  const until = Math.max(expires, grace > now ? grace : 0);
  if (until <= now) return end(ctx.ended || 'canceled', 'expired');

  const inGrace = expires <= now && grace > now;
  const trial = tx.offerDiscountType === 'FREE_TRIAL' || (Number(tx.offerType) === 1 && !(Number(tx.price) > 0));
  const status = inGrace ? 'past_due' : trial ? 'trialing' : 'active';
  if (!trial && Number(tx.price) > 0) referralPayment(tx, user, { kind: 'subscription', plan: p.plan, interval: p.interval });
  let cancelsAt = null;
  if (ctx.renewal && Number(ctx.renewal.autoRenewStatus) === 0) cancelsAt = isoMs(expires);
  else if (!ctx.renewal && holds && !isNew) cancelsAt = user.max_plan_cancels_at || null;

  const wasLive = plans.isSubscribed(user);
  const before = { plan: wasLive ? user.max_plan : null, sub: user.max_subscription_id };
  const stripeSub = wasLive && before.sub && !String(before.sub).startsWith('apple:') ? before.sub : null;
  plans.activate(user, {
    plan: p.plan, interval: p.interval, status,
    subscription_id: id,
    renews_at: isoMs(inGrace ? grace : expires),
    cancels_at: cancelsAt,
    trial_ends_at: trial ? isoMs(expires) : null,
  });

  const started = !wasLive || before.sub !== id;
  if (started) {
    const sub = { plan: p.plan, interval: p.interval, status, renews_at: isoMs(expires), trial_ends_at: trial ? isoMs(expires) : null, billed_by: 'apple', price_text: priceText(tx) };
    if (tx.environment !== 'Sandbox') { try { require('./maxEmails').sendStarted({ user: userById(user.id) || user, sub }); } catch (e) { /* email only */ } }
    logActivity(user, 'max_plan_started', `${plans.PLANS[p.plan].name} started in the iPhone app${trial ? ' (free trial)' : ''}`);
    notifyAdmin({ type: 'apple_subscription', title: `App Store: ${p.name}${trial ? ' — free trial' : ''}${sandboxTag(tx)}`, detail: user.email, icon: 'credit-card' });
    mailAdmin(`${plans.PLANS[p.plan].name} started in the iPhone app — ${user.email}${sandboxTag(tx)}`, [
      `${user.email} subscribed to ${p.name} through the App Store${trial ? ' (free trial until ' + String(isoMs(expires)).slice(0, 10) + ')' : priceText(tx) ? ' at ' + priceText(tx) : ''}.`,
      'Apple bills, renews and refunds this one: it will not appear in Stripe, and they cancel it in their iPhone Settings.',
      stripeSub ? `They ALSO have a live Stripe MAX subscription (${stripeSub}) — they are paying twice. Cancel or refund the Stripe one.` : '',
      `Apple original transaction: ${tx.originalTransactionId}`,
    ].filter(Boolean));
  } else if (before.plan && before.plan !== p.plan) {
    logActivity(user, 'max_plan_changed', `${plans.PLANS[before.plan].name} → ${plans.PLANS[p.plan].name} (App Store)`);
  }
  return { state: started ? 'started' : 'renewed', plan: p.plan, status };
}

// ── The app: a purchase, or anything StoreKit still holds ───────────────────
// Returns { state, … } for the reply; throws AppleError for a refusal.
function processFromApp(signed, currentUser, opts = {}) {
  const { tx, product: p } = verifyTransaction(signed, opts);
  const owner = ownerOf(tx, currentUser);
  const mine = owner.user && owner.user.id === currentUser.id;

  if (p.kind === 'credits') {
    if (tx.revocationDate) return { state: 'refunded', product: p.id, transaction_id: String(tx.transactionId) };
    const out = grantCredits(tx, owner.user, p, owner.via);
    return { ...out, product: p.id, transaction_id: String(tx.transactionId), other_account: mine ? null : maskEmail(owner.user.email) };
  }
  // A subscription another account already holds is not switched on twice.
  if (!mine) {
    throw new AppleError(`This App Store subscription already belongs to ${maskEmail(owner.user.email)}. Sign in to that account to use it.`, 409, 'APPLE_OTHER_ACCOUNT');
  }
  const out = applySubscription(tx, owner.user, p, opts);
  return { ...out, product: p.id, transaction_id: String(tx.transactionId) };
}

// ── Apple: App Store Server Notifications V2 ────────────────────────────────
// https://developer.apple.com/documentation/appstoreservernotifications
function handleNotification(signedPayload, opts = {}) {
  let n;
  try { n = verifyJws(signedPayload, opts); } catch (e) { throw new AppleError('Notification did not verify: ' + e.message, 400, 'APPLE_UNVERIFIED'); }
  const data = n.data || {};
  if (data.bundleId && data.bundleId !== bundleId()) throw new AppleError('Notification is for a different app.', 400, 'APPLE_WRONG_APP');
  const uuid = String(n.notificationUUID || '');
  if (uuid && db().prepare('SELECT 1 FROM apple_notifications WHERE notification_uuid = ?').get(uuid)) return { state: 'duplicate', type: n.notificationType };

  const type = n.notificationType;
  const subtype = n.subtype || null;
  let outcome = { state: 'ignored' };
  let txId = null;
  try {
    if (type === 'TEST') {
      outcome = { state: 'test' };
      console.log('[Apple IAP] test notification received — App Store Server Notifications are reaching this server');
    } else if (data.signedTransactionInfo) {
      if (data.environment === 'Sandbox' && !sandboxAllowed()) { outcome = { state: 'sandbox_off' }; }
      else {
        const { tx, product: p } = verifyTransaction(data.signedTransactionInfo, opts);
        txId = String(tx.transactionId);
        const renewal = verifyRenewal(data.signedRenewalInfo, opts);
        outcome = notificationFor(type, subtype, tx, p, renewal, opts);
      }
    }
  } finally {
    if (uuid) {
      db().prepare('INSERT OR IGNORE INTO apple_notifications (notification_uuid, type, subtype, transaction_id, outcome) VALUES (?, ?, ?, ?, ?)')
        .run(uuid, type || null, subtype, txId, outcome && outcome.state ? outcome.state : null);
    }
  }
  return { ...outcome, type, subtype };
}

function notificationFor(type, subtype, tx, p, renewal, opts) {
  if (p.kind === 'credits') {
    if (type === 'REFUND') return refundCredits(tx);
    if (type === 'REFUND_REVERSED') return reverseRefund(tx);
    if (type === 'ONE_TIME_CHARGE' || type === 'CONSUMPTION_REQUEST') {
      if (type === 'CONSUMPTION_REQUEST') {
        mailAdmin('Apple is deciding a refund request for a BOQ pack', [
          `A buyer has asked Apple to refund transaction ${tx.transactionId} (${p.name}). Apple decides; if it refunds, the credits come off their balance automatically.`,
        ]);
      }
      if (recorded(tx.transactionId)) return { state: 'already' };
      const owner = ownerOf(tx, null);
      if (!owner.user) return unmatched(tx, p);
      return grantCredits(tx, owner.user, p, 'notification');
    }
    return { state: 'ignored' };
  }

  // A subscription event.
  const owner = ownerOf(tx, null);
  if (!owner.user) return unmatched(tx, p);
  const user = owner.user;
  const before = userById(user.id) || user;
  let out;
  switch (type) {
    case 'SUBSCRIBED':
    case 'DID_RENEW':
    case 'OFFER_REDEEMED':
    case 'RENEWAL_EXTENDED':
    case 'DID_CHANGE_RENEWAL_PREF':
    case 'DID_CHANGE_RENEWAL_STATUS':
    case 'PRICE_INCREASE':
    case 'REFUND_DECLINED':
    case 'REFUND_REVERSED':
      out = applySubscription(tx, user, p, { ...opts, renewal });
      break;
    case 'DID_FAIL_TO_RENEW':
      // In a grace period the plan stays on (past_due) while Apple retries
      // the card; with no grace period it is off until a renewal succeeds.
      out = applySubscription(tx, user, p, { ...opts, renewal, ended: 'unpaid' });
      break;
    case 'GRACE_PERIOD_EXPIRED':
      out = applySubscription(tx, user, p, { ...opts, renewal: { ...(renewal || {}), gracePeriodExpiresDate: 0 }, ended: 'unpaid' });
      break;
    case 'EXPIRED':
      out = applySubscription(tx, user, p, { ...opts, renewal, ended: 'canceled' });
      break;
    case 'REFUND':
    case 'REVOKE':
      out = applySubscription({ ...tx, revocationDate: tx.revocationDate || Date.now() }, user, p, { ...opts, renewal });
      break;
    default:
      return { state: 'ignored' };
  }
  tellPeople(type, subtype, tx, before, out);
  return out;
}

// Emails for the admin and, on a failed renewal, the customer (maxNotices.js).
// Starts are emailed by applySubscription; this covers what happens after.
function tellPeople(type, subtype, tx, before, out) {
  try {
    const notices = require('./maxNotices');
    const sandbox = tx.environment === 'Sandbox';
    const user = userById(before.id) || before;
    const holds = before.max_subscription_id === subId(tx);
    if (type === 'DID_CHANGE_RENEWAL_STATUS' && holds) {
      if (subtype === 'AUTO_RENEW_DISABLED') notices.cancelled({ user, endsAt: isoMs(tx.expiresDate), source: 'app', sandbox });
      else if (subtype === 'AUTO_RENEW_ENABLED') notices.resumed({ user, sandbox });
    } else if (type === 'DID_FAIL_TO_RENEW') {
      // One reminder run per billing spell: keyed by the period that failed.
      notices.paymentFailed({ user, provider: 'apple', key: String(tx.originalTransactionId || tx.transactionId) + ':' + String(tx.expiresDate || ''), subscriptionId: subId(tx), sandbox });
    } else if (type === 'DID_RENEW') {
      notices.paymentRecovered({ user, sandbox });
    }
    if (out && out.state === 'ended') {
      // A voluntary expiry was announced when they turned renewal off.
      const why = type === 'REFUND' || type === 'REVOKE' ? 'refund' : (type === 'GRACE_PERIOD_EXPIRED' || subtype === 'BILLING_RETRY' ? 'payment' : null);
      if (why || !before.max_plan_cancels_at) notices.ended({ user, why: why || 'canceled', sandbox });
      notices.planEnded({ user, sandbox });
    }
  } catch (e) { console.error('[Apple IAP] notices failed:', e.message); }
}

function unmatched(tx, p) {
  console.error(`[Apple IAP] transaction ${tx.transactionId} (${p.id}) names no account we know (appAccountToken ${tx.appAccountToken || 'none'})`);
  notifyAdmin({ type: 'apple_unmatched', title: 'App Store purchase not matched to an account', detail: `${p.name} — transaction ${tx.transactionId}`, icon: 'alert' });
  mailAdmin('App Store purchase NOT matched to an account', [
    `Apple reported ${p.name} (transaction ${tx.transactionId}, original ${tx.originalTransactionId}) but it names no AI QS account.`,
    'It will apply itself if the buyer opens the app signed in and taps Restore purchases. If they contact you, ask which email they use in the app.',
  ]);
  return { state: 'unmatched' };
}

module.exports = {
  catalogue, products, product, accountToken, userForToken, maskEmail,
  verifyTransaction, processFromApp, handleNotification, applySubscription, grantCredits, refundCredits,
  AppleError, bundleId, sandboxAllowed, SUBSCRIPTION_GROUP,
  _tellPeople: tellPeople,
};
