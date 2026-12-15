// ═══════════════════════════════════════════════════════════════════════════════
// In-app purchases on Android — server/googlePlay.js
//
// Inside the Android app, BOQ credits and the MAX packages are sold through
// Google Play Billing (Google Play's payments policy), never through Stripe.
// The Android twin of appleIap.js: same products, same ids, same effect.
//
//   BOQ credit packs   one-time products, consumed once credited so they can
//                      be bought again — credits added to users.free_credits
//   MAX packages       subscriptions, one base plan each — written onto the
//                      same plan columns Stripe and Apple use (maxPlans), with
//                      max_subscription_id = 'google:' + purchase token
//
// Nothing the app sends is trusted as it stands: the app hands over the
// product id and Google's purchase token, and the server asks Google itself
// (Google Play Developer API) what that token bought, for which app, and
// whether it is paid. Two ways a purchase arrives:
//
//   the app      after a purchase, a restore, or on launch for anything not
//                yet acknowledged: POST /api/google/purchase | /restore
//   Google       Real-time developer notifications (Pub/Sub push): renewals,
//                cancellations, payment problems, refunds, expiry, a pending
//                payment that went through — POST /api/google/notifications.
//                A notification is only a hint: the purchase is fetched from
//                Google again before anything changes.
//
// Whichever comes first does the work; the other finds the purchase already
// recorded (google_purchases) and does nothing. Who it belongs to: the
// account that first bought it (or the purchase it replaced), the account
// named by the obfuscated account id the app passed Google at purchase (the
// same UUID as Apple's appAccountToken, users.apple_account_token), or —
// only for a purchase that names no account — whoever is signed in.
//
// A purchase Google is not told about within three days is refunded by
// Google, so the server acknowledges (subscriptions) or consumes (packs) as
// soon as it has applied one. The app does the same as a fallback.
//
// Environment:
//   GOOGLE_PLAY_SERVICE_ACCOUNT  the service-account key file (JSON, or base64)
//                                that Play Console lets view and manage orders.
//                                Defaults to FCM_SERVICE_ACCOUNT, so the
//                                Firebase account can do both once invited.
//   GOOGLE_PLAY_PACKAGE          the app's package name (uk.co.theaiqs.portal)
//   GOOGLE_PLAY_PRODUCT_PREFIX   product ids are <prefix>.boq5, <prefix>.max.monthly…
//                                (defaults to the package name)
//   GOOGLE_PLAY_ENABLED          '0' hides every Google Play buy button
//   GOOGLE_PLAY_ALLOW_TEST       '0' refuses licence-tester purchases. On by
//                                default: Google's reviewers and your testers
//                                buy with test cards.
//   GOOGLE_PLAY_RTDN_TOKEN       optional: the ?token= on the notification
//                                push URL. Without it notifications are still
//                                safe (each is re-checked with Google).
// ═══════════════════════════════════════════════════════════════════════════════

const jwt = require('jsonwebtoken');
const plans = require('./maxPlans');
const apple = require('./appleIap');

let _db = null;
function db() { if (!_db) _db = require('./database'); return _db; }

function packageName() { return String(process.env.GOOGLE_PLAY_PACKAGE || 'uk.co.theaiqs.portal').trim(); }
function prefix() { return String(process.env.GOOGLE_PLAY_PRODUCT_PREFIX || packageName()).trim().replace(/\.+$/, ''); }
function enabled() { return String(process.env.GOOGLE_PLAY_ENABLED || '1').trim() !== '0'; }
function testAllowed() { return String(process.env.GOOGLE_PLAY_ALLOW_TEST || '1').trim() !== '0'; }

// ── The catalogue ────────────────────────────────────────────────────────────
// The same ids as the App Store. Each subscription has one base plan, named
// after its period (Play Console asks for both ids). Prices come from Google
// Play, localised to the buyer, never from here.
const PACKS = [1, 5, 10, 20];
const SUBS = [
  { suffix: 'max.monthly', plan: 'max', interval: 'month', basePlan: 'monthly' },
  { suffix: 'max.yearly', plan: 'max', interval: 'year', basePlan: 'yearly' },
  { suffix: 'maxvis.monthly', plan: 'max_visualiser', interval: 'month', basePlan: 'monthly' },
  { suffix: 'maxvis.yearly', plan: 'max_visualiser', interval: 'year', basePlan: 'yearly' },
];

function products() {
  const p = prefix();
  const out = {};
  for (const n of PACKS) {
    out[p + '.boq' + n] = { id: p + '.boq' + n, kind: 'credits', credits: n, name: n === 1 ? '1 BOQ credit' : n + ' BOQ credits' };
  }
  for (const s of SUBS) {
    out[p + '.' + s.suffix] = { id: p + '.' + s.suffix, kind: 'subscription', plan: s.plan, interval: s.interval, base_plan: s.basePlan, name: plans.PLANS[s.plan].name + (s.interval === 'year' ? ' (yearly)' : ' (monthly)') };
  }
  return out;
}
function product(id) { return products()[id] || null; }
function catalogue() {
  const all = Object.values(products());
  return { packs: all.filter((p) => p.kind === 'credits'), subscriptions: all.filter((p) => p.kind === 'subscription') };
}

// ── Errors ───────────────────────────────────────────────────────────────────
// status 4xx: refused for good (the app leaves the purchase unacknowledged,
// so Google refunds it after three days). 5xx / retry: try again later.
class GoogleError extends Error {
  constructor(message, status = 400, code = 'GOOGLE_INVALID') { super(message); this.status = status; this.code = code; }
}

// ── Talking to Google ────────────────────────────────────────────────────────
let fetchImpl = (...a) => fetch(...a);
function _setFetch(fn) { fetchImpl = fn || ((...a) => fetch(...a)); cachedToken = null; }

function serviceAccount(env = process.env) {
  const own = String(env.GOOGLE_PLAY_SERVICE_ACCOUNT || '').trim();
  let raw = own || String(env.FCM_SERVICE_ACCOUNT || '').trim();
  const name = own ? 'GOOGLE_PLAY_SERVICE_ACCOUNT' : 'FCM_SERVICE_ACCOUNT';
  if (!raw) return { configured: false, why: 'GOOGLE_PLAY_SERVICE_ACCOUNT is not set on the server' };
  if (!raw.startsWith('{')) { try { raw = Buffer.from(raw, 'base64').toString('utf8').trim(); } catch (e) { /* not base64 */ } }
  try {
    const j = JSON.parse(raw);
    const key = String(j.private_key || '').replace(/\\n/g, '\n');
    if (!j.client_email || !key.includes('BEGIN')) return { configured: false, why: name + ' is not a service-account key file' };
    return { configured: true, clientEmail: j.client_email, key, from: name };
  } catch (e) {
    return { configured: false, why: name + ' is not valid JSON' };
  }
}

let cachedToken = null;
async function accessToken() {
  const sa = serviceAccount();
  if (!sa.configured) throw new GoogleError('Google Play purchases cannot be checked yet: ' + sa.why + '.', 503, 'GOOGLE_NOT_CONFIGURED');
  const now = Date.now();
  if (cachedToken && cachedToken.email === sa.clientEmail && now - cachedToken.at < 50 * 60 * 1000) return cachedToken.token;
  const assertion = jwt.sign(
    { iss: sa.clientEmail, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: 'https://oauth2.googleapis.com/token' },
    sa.key, { algorithm: 'RS256', expiresIn: 3600 }
  );
  let res; let data = {};
  try {
    res = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer') + '&assertion=' + encodeURIComponent(assertion),
    });
    data = await res.json().catch(() => ({}));
  } catch (e) { throw new GoogleError('Google did not answer just now. The purchase is safe with Google — it is tried again.', 503, 'GOOGLE_RETRY'); }
  if (!res.ok || !data.access_token) throw new GoogleError('Google refused the server\'s sign-in (' + (data.error_description || data.error || res.status) + ').', 503, 'GOOGLE_NOT_CONFIGURED');
  cachedToken = { token: data.access_token, email: sa.clientEmail, at: now };
  return cachedToken.token;
}

const API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/';
const enc = encodeURIComponent;

// GET or POST the Android Publisher API. 404/400/410 from Google mean the
// token is not a purchase of this app: refused for good.
async function play(method, path, body) {
  const token = await accessToken();
  let res; let data = {};
  try {
    res = await fetchImpl(API + enc(packageName()) + path, {
      method,
      headers: { authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    data = text ? JSON.parse(text) : {};
  } catch (e) {
    throw new GoogleError('Google did not answer just now. The purchase is safe with Google — it is tried again.', 503, 'GOOGLE_RETRY');
  }
  if (res.ok) return data;
  const why = (data && data.error && (data.error.message || data.error.status)) || String(res.status);
  if (res.status === 401 || res.status === 403) {
    throw new GoogleError('Google Play would not let the server check purchases (' + why + '). In Play Console invite the service account under Users and permissions.', 503, 'GOOGLE_NO_ACCESS');
  }
  if (res.status === 400 || res.status === 404 || res.status === 410) {
    throw new GoogleError('Google Play does not recognise that purchase for this app (' + why + ').', 400, 'GOOGLE_UNVERIFIED');
  }
  throw new GoogleError('Google did not answer just now (' + why + '). The purchase is safe with Google — it is tried again.', 503, 'GOOGLE_RETRY');
}

// ── What a purchase token bought ─────────────────────────────────────────────
// Normalised: { token, kind, productId, product, orderId, accountToken, test,
//   acknowledged, … } plus, for packs, quantity / state (purchased | pending |
//   cancelled) / consumed, and for subscriptions state (Google's
//   SUBSCRIPTION_STATE_*), expiresAt, autoRenew, trial, linkedToken, price.
async function fetchPack(productId, token) {
  const r = await play('GET', '/purchases/products/' + enc(productId) + '/tokens/' + enc(token));
  const state = Number(r.purchaseState) === 0 ? 'purchased' : Number(r.purchaseState) === 2 ? 'pending' : 'cancelled';
  return {
    token, kind: 'credits', productId, orderId: r.orderId || null,
    accountToken: r.obfuscatedExternalAccountId || null,
    test: r.purchaseType !== undefined && Number(r.purchaseType) === 0,
    acknowledged: Number(r.acknowledgementState) === 1,
    consumed: Number(r.consumptionState) === 1,
    quantity: Math.max(1, parseInt(r.quantity, 10) || 1),
    purchasedAt: Number(r.purchaseTimeMillis) || null,
    state,
  };
}

function money(p) {
  if (!p || !p.currencyCode) return null;
  const n = Number(p.units || 0) + Number(p.nanos || 0) / 1e9;
  if (!(n > 0)) return null;
  try { return new Intl.NumberFormat('en-GB', { style: 'currency', currency: p.currencyCode }).format(n); } catch (e) { return null; }
}

async function fetchSubscription(token) {
  const r = await play('GET', '/purchases/subscriptionsv2/tokens/' + enc(token));
  const items = Array.isArray(r.lineItems) ? r.lineItems : [];
  const item = items.slice().sort((a, b) => (Date.parse(b.expiryTime || '') || 0) - (Date.parse(a.expiryTime || '') || 0))[0] || {};
  const offer = item.offerDetails || {};
  const phase = item.offerPhase || {};
  const plan = item.autoRenewingPlan || {};
  return {
    token, kind: 'subscription', productId: item.productId || null,
    basePlan: offer.basePlanId || null,
    orderId: r.latestOrderId || null,
    accountToken: (r.externalAccountIdentifiers && r.externalAccountIdentifiers.obfuscatedExternalAccountId) || null,
    test: !!r.testPurchase,
    acknowledged: r.acknowledgementState === 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
    state: r.subscriptionState || 'SUBSCRIPTION_STATE_UNSPECIFIED',
    expiresAt: Date.parse(item.expiryTime || '') || 0,
    autoRenew: plan.autoRenewEnabled !== false && r.subscriptionState !== 'SUBSCRIPTION_STATE_CANCELED',
    trial: !!phase.freeTrial || /trial/i.test(String(offer.offerId || '')),
    linkedToken: r.linkedPurchaseToken || null,
    price: money(plan.recurringPrice),
  };
}

// Check a purchase from the app: genuine, for this app, a product we sell,
// paid (or pending), and not a test purchase when tests are off.
async function verify(productId, token) {
  if (!token || typeof token !== 'string' || token.length > 4096) throw new GoogleError('purchaseToken missing', 400, 'GOOGLE_INVALID');
  const p = product(productId);
  if (!p) throw new GoogleError('That is not something AI QS sells (' + productId + ').', 400, 'GOOGLE_UNKNOWN_PRODUCT');
  const purchase = p.kind === 'credits' ? await fetchPack(p.id, token) : await fetchSubscription(token);
  // A subscription token names its own product: it must be one we sell.
  const bought = product(purchase.productId);
  if (!bought || bought.kind !== p.kind) throw new GoogleError('That purchase is for a different product (' + purchase.productId + ').', 400, 'GOOGLE_UNKNOWN_PRODUCT');
  if (purchase.test && !testAllowed()) throw new GoogleError('Test purchases are switched off.', 400, 'GOOGLE_TEST_OFF');
  return { purchase, product: bought };
}

// ── Accounts and records ─────────────────────────────────────────────────────
const userById = (id) => (id ? db().prepare('SELECT * FROM users WHERE id = ?').get(id) || null : null);
function recorded(token) { return db().prepare('SELECT * FROM google_purchases WHERE purchase_token = ?').get(String(token)) || null; }

function record(purchase, user, p, credits) {
  const iso = (n) => (n ? new Date(n).toISOString() : null);
  db().prepare(`INSERT INTO google_purchases
    (purchase_token, order_id, user_id, product_id, kind, credits, plan, interval, test, linked_purchase_token, state, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(purchase_token) DO UPDATE SET order_id = COALESCE(excluded.order_id, order_id), product_id = excluded.product_id,
      plan = excluded.plan, interval = excluded.interval, state = excluded.state, expires_at = excluded.expires_at, updated_at = CURRENT_TIMESTAMP`).run(
    String(purchase.token), purchase.orderId, user.id, p.id, p.kind, credits || 0, p.plan || null, p.interval || null,
    purchase.test ? 1 : 0, purchase.linkedToken || null, purchase.state || null, iso(purchase.expiresAt),
  );
}

// Who a purchase belongs to. `current` is the signed-in account (the app), or
// null (a notification).
function ownerOf(purchase, current) {
  let row = recorded(purchase.token);
  // A plan change gives a new token that names the one it replaced.
  if (!row && purchase.linkedToken) row = recorded(purchase.linkedToken);
  if (row) { const u = userById(row.user_id); if (u) return { user: u, via: 'history' }; }
  const byToken = apple.userForToken(purchase.accountToken);
  if (byToken) return { user: byToken, via: 'token' };
  if (current) return { user: userById(current.id) || current, via: 'session' };
  return { user: null, via: null };
}

// ── Telling people ───────────────────────────────────────────────────────────
function notifyAdmin(n) {
  try { const { notifyAdmin: bell } = require('./routes'); if (typeof bell === 'function') bell(n); } catch (e) { /* notification only */ }
}
function mailAdmin(subject, paragraphs) {
  try {
    const mailer = require('./mailer');
    const { ADMIN_EMAIL } = require('./creditNotifications');
    mailer.sendMail({ platform: true, type: 'google_purchase_admin', to: ADMIN_EMAIL, subject, heading: subject, paragraphs }).catch(() => {});
  } catch (e) { /* notification only */ }
}
function logActivity(user, eventType, text) {
  try { require('./activityRoutes').logActivity({ event_type: eventType, title: (user.full_name || user.email) + ' — ' + text, user_id: user.id, user_name: user.full_name, user_email: user.email }); } catch (e) { /* audit only */ }
}
const testTag = (purchase) => (purchase.test ? ' [test]' : '');

// Tell Google the purchase is dealt with. Best effort: the app does it too,
// and anything left is redone on the next delivery.
async function settleWithGoogle(purchase, p) {
  try {
    if (p.kind === 'credits') {
      if (purchase.consumed) return 'consumed';
      await play('POST', '/purchases/products/' + enc(p.id) + '/tokens/' + enc(purchase.token) + ':consume');
      return 'consumed';
    }
    if (purchase.acknowledged) return 'acknowledged';
    await play('POST', '/purchases/subscriptions/' + enc(p.id) + '/tokens/' + enc(purchase.token) + ':acknowledge', {});
    return 'acknowledged';
  } catch (e) {
    console.warn(`[Google Play] could not ${p.kind === 'credits' ? 'consume' : 'acknowledge'} ${p.id}: ${e.message}`);
    return 'later';
  }
}

// ── BOQ credits ──────────────────────────────────────────────────────────────
function grantCredits(purchase, user, p, source) {
  const credits = p.credits * Math.max(1, purchase.quantity || 1);
  const { v4: uuidv4 } = require('uuid');
  let granted = false;
  db().transaction(() => {
    if (recorded(purchase.token)) return;
    record(purchase, user, p, credits);
    db().prepare('INSERT INTO usage_log (id, user_id, action, detail) VALUES (?, ?, ?, ?)')
      .run('ul_' + uuidv4().slice(0, 8), user.id, 'doc_paid', 'Google Play order ' + (purchase.orderId || purchase.token.slice(0, 24)));
    db().prepare('UPDATE users SET free_credits = COALESCE(free_credits, 0) + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(credits, user.id);
    granted = true;
  })();
  if (!granted) return { state: 'already', credits: 0 };
  console.log(`[Google Play] ${credits} BOQ credit(s) to ${user.email} (order ${purchase.orderId || '?'}, via ${source})${testTag(purchase)}`);
  referralPayment(purchase, user, { kind: 'pack', credits });

  const name = credits === 1 ? 'BOQ Credit Pack (1 credit)' : `BOQ Credit Pack (${credits} credits)`;
  if (!purchase.test) {
    try {
      require('./stripe-webhook').sendPurchaseEmail({
        email: user.email, name: user.full_name, packageName: name,
        detailLines: [`${credits} BOQ credit${credits === 1 ? '' : 's'} added to your account — ready to use straight away.`, 'Paid through Google Play.'],
      });
    } catch (e) { /* email only */ }
  }
  let balance = null;
  try { balance = require('./boqCredits').getBoqBalance(user.id).total; } catch (e) { balance = null; }
  notifyAdmin({ type: 'google_purchase', title: `Google Play: ${name}${testTag(purchase)}`, detail: user.email, icon: 'credit-card' });
  mailAdmin(`BOQ pack bought in the Android app — ${user.email} (+${credits} credit${credits === 1 ? '' : 's'})${testTag(purchase)}`, [
    `${user.email} bought ${name} through Google Play. The credits are on their account.`,
    balance === Infinity ? 'They are on an unlimited plan, so the credits are held in reserve.' : balance != null ? `Their balance is now ${balance}.` : '',
    'Google pays this out with your Play earnings, less Google\'s service fee — it will not appear in Stripe.',
    `Google Play order: ${purchase.orderId || 'not given'}${purchase.test ? ' (licence-tester purchase — no money taken)' : ''}`,
  ].filter(Boolean));
  logActivity(user, 'google_purchase', `${name} bought in the Android app`);
  return { state: 'granted', credits };
}

// A paying Google Play purchase counts for whoever referred the buyer.
// Licence-tester purchases never do. Google gives the price only as text in
// the buyer's currency, so the GBP list price stands in for it.
function referralPayment(purchase, user, what) {
  if (purchase.test || !purchase.orderId) return;
  const referrals = require('./referrals');
  referrals.quietly('Google Play', () => referrals.recordPayment({
    userId: user.id, ref: 'google:' + purchase.orderId, refundRef: 'google-token:' + purchase.token,
    kind: what.kind, credits: what.credits, plan: what.plan, interval: what.interval,
    amountPence: referrals.listPence(what), currency: 'gbp', source: 'google',
  }));
}
function referralRefund(token, orderId) {
  const referrals = require('./referrals');
  referrals.quietly('Google Play refund', () => referrals.voidPayment({ ref: orderId ? 'google:' + orderId : null, refundRef: 'google-token:' + token }, { reason: 'refunded by Google' }));
}

// A refunded (voided) pack: take the credits back (never below zero), once.
function refundCredits(token) {
  referralRefund(token);
  const row = recorded(token);
  if (!row || row.kind !== 'credits' || row.refunded_credits > 0) return { state: row ? 'already' : 'unknown' };
  const user = userById(row.user_id);
  if (!user) return { state: 'unknown' };
  const take = Math.min(row.credits, Math.max(0, user.free_credits || 0));
  db().transaction(() => {
    db().prepare('UPDATE google_purchases SET refunded_credits = ?, revoked_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE purchase_token = ?').run(row.credits, row.purchase_token);
    db().prepare('UPDATE users SET free_credits = MAX(0, COALESCE(free_credits, 0) - ?), updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(row.credits, user.id);
  })();
  const short = row.credits - take;
  const tag = row.test ? ' [test]' : '';
  notifyAdmin({ type: 'google_refund', title: `Google Play refund: ${row.credits} BOQ credit(s)${tag}`, detail: user.email, icon: 'credit-card' });
  mailAdmin(`Google refunded a BOQ pack — ${user.email} (−${row.credits} credit${row.credits === 1 ? '' : 's'})${tag}`, [
    `Google Play refunded ${user.email}'s purchase of ${row.credits} BOQ credit${row.credits === 1 ? '' : 's'} (order ${row.order_id || 'not given'}).`,
    short > 0
      ? `${take} credit${take === 1 ? ' was' : 's were'} taken back; ${short} had already been used on jobs, so their balance is now 0.`
      : `The ${row.credits} credit${row.credits === 1 ? ' has' : 's have'} been taken back off their balance.`,
  ]);
  logActivity(user, 'google_refund', `Google Play refund — ${row.credits} BOQ credit(s) taken back`);
  return { state: 'refunded', credits: row.credits, short };
}

// ── MAX subscriptions ────────────────────────────────────────────────────────
const subId = (token) => 'google:' + String(token);
const LIVE = ['SUBSCRIPTION_STATE_ACTIVE', 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD', 'SUBSCRIPTION_STATE_CANCELED'];

// Bring the account's plan in step with what Google says about one
// subscription. ctx.revoked: Google refunded and revoked it.
function applySubscription(purchase, user, p, ctx = {}) {
  const now = ctx.now || Date.now();
  const id = subId(purchase.token);
  const isNew = !recorded(purchase.token);
  record(purchase, user, p, 0);
  if (ctx.revoked) db().prepare('UPDATE google_purchases SET revoked_at = CURRENT_TIMESTAMP WHERE purchase_token = ?').run(String(purchase.token));
  user = userById(user.id) || user;
  const holds = user.max_subscription_id === id;

  const end = (status, why) => {
    if (holds && plans.isSubscribed(user)) {
      plans.deactivate(user, status);
      logActivity(user, 'max_plan_ended', `MAX package ended (${why}, Google Play)`);
      return { state: 'ended', why };
    }
    return { state: why };
  };
  if (ctx.revoked) return end('canceled', 'refunded');
  if (purchase.state === 'SUBSCRIPTION_STATE_PENDING') return { state: 'pending' };
  if (purchase.state === 'SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED') return { state: 'cancelled' };
  if (purchase.state === 'SUBSCRIPTION_STATE_ON_HOLD') return end('unpaid', 'on_hold');
  if (purchase.state === 'SUBSCRIPTION_STATE_PAUSED') return end('paused', 'paused');
  // A subscription that was replaced (a plan change) is not this account's
  // plan any more: it says nothing.
  if (!holds && db().prepare('SELECT 1 FROM google_purchases WHERE linked_purchase_token = ? LIMIT 1').get(String(purchase.token))) return { state: 'superseded' };
  if (!LIVE.includes(purchase.state) || !(purchase.expiresAt > now)) return end('canceled', 'expired');

  const inGrace = purchase.state === 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD';
  const status = inGrace ? 'past_due' : purchase.trial ? 'trialing' : 'active';
  if (!purchase.trial && !inGrace) referralPayment(purchase, user, { kind: 'subscription', plan: p.plan, interval: p.interval });
  const expires = new Date(purchase.expiresAt).toISOString();
  const wasLive = plans.isSubscribed(user);
  const before = { plan: wasLive ? user.max_plan : null, sub: user.max_subscription_id };
  const stripeSub = wasLive && plans.billedBy(user) === 'stripe' ? before.sub : null;
  plans.activate(user, {
    plan: p.plan, interval: p.interval, status,
    subscription_id: id,
    renews_at: expires,
    cancels_at: purchase.autoRenew ? null : expires,
    trial_ends_at: purchase.trial ? expires : null,
  });

  const started = !wasLive || before.sub !== id;
  const replaced = started && purchase.linkedToken && before.sub === subId(purchase.linkedToken);
  if (started && !replaced) {
    const sub = { plan: p.plan, interval: p.interval, status, renews_at: expires, trial_ends_at: purchase.trial ? expires : null, billed_by: 'google', price_text: purchase.price };
    if (!purchase.test) { try { require('./maxEmails').sendStarted({ user: userById(user.id) || user, sub }); } catch (e) { /* email only */ } }
    logActivity(user, 'max_plan_started', `${plans.PLANS[p.plan].name} started in the Android app${purchase.trial ? ' (free trial)' : ''}`);
    notifyAdmin({ type: 'google_subscription', title: `Google Play: ${p.name}${purchase.trial ? ' — free trial' : ''}${testTag(purchase)}`, detail: user.email, icon: 'credit-card' });
    mailAdmin(`${plans.PLANS[p.plan].name} started in the Android app — ${user.email}${testTag(purchase)}`, [
      `${user.email} subscribed to ${p.name} through Google Play${purchase.trial ? ' (free trial until ' + expires.slice(0, 10) + ')' : purchase.price ? ' at ' + purchase.price : ''}.`,
      'Google bills, renews and refunds this one: it will not appear in Stripe, and they cancel it in the Play Store app.',
      stripeSub ? `They ALSO have a live Stripe MAX subscription (${stripeSub}) — they are paying twice. Cancel or refund the Stripe one.` : '',
      `Google Play order: ${purchase.orderId || 'not given'}`,
    ].filter(Boolean));
  } else if (before.plan && before.plan !== p.plan) {
    logActivity(user, 'max_plan_changed', `${plans.PLANS[before.plan].name} → ${plans.PLANS[p.plan].name} (Google Play)`);
  }
  return { state: started && !replaced ? 'started' : 'renewed', plan: p.plan, status };
}

// ── The app: a purchase, or one Google still holds unacknowledged ───────────
// Returns { state, … } for the reply; throws GoogleError for a refusal.
async function processFromApp({ productId, purchaseToken }, currentUser) {
  const { purchase, product: p } = await verify(productId, purchaseToken);
  const owner = ownerOf(purchase, currentUser);
  const mine = owner.user && owner.user.id === currentUser.id;
  const base = { product: p.id, kind: p.kind };

  if (p.kind === 'credits') {
    if (purchase.state === 'pending') return { ...base, state: 'pending' };
    if (purchase.state !== 'purchased') throw new GoogleError('That Google Play purchase was cancelled, so nothing was added.', 400, 'GOOGLE_CANCELLED');
    const out = grantCredits(purchase, owner.user, p, owner.via);
    await settleWithGoogle(purchase, p);
    return { ...base, ...out, other_account: mine ? null : apple.maskEmail(owner.user.email) };
  }
  // A subscription another account already holds is not switched on twice.
  if (!mine) {
    throw new GoogleError(`This Google Play subscription already belongs to ${apple.maskEmail(owner.user.email)}. Sign in to that account to use it.`, 409, 'GOOGLE_OTHER_ACCOUNT');
  }
  const out = applySubscription(purchase, owner.user, p);
  if (out.state !== 'pending' && out.state !== 'cancelled') await settleWithGoogle(purchase, p);
  return { ...base, ...out };
}

// ── Google: Real-time developer notifications ───────────────────────────────
// https://developer.android.com/google/play/billing/rtdn-reference
// body: the Pub/Sub push envelope { message: { data: base64 JSON, messageId } }
const SUB_TYPES = {
  1: 'RECOVERED', 2: 'RENEWED', 3: 'CANCELED', 4: 'PURCHASED', 5: 'ON_HOLD', 6: 'IN_GRACE_PERIOD',
  7: 'RESTARTED', 8: 'PRICE_CHANGE_CONFIRMED', 9: 'DEFERRED', 10: 'PAUSED', 11: 'PAUSE_SCHEDULE_CHANGED',
  12: 'REVOKED', 13: 'EXPIRED', 19: 'PRICE_CHANGE_UPDATED', 20: 'PENDING_PURCHASE_CANCELED',
};

async function handleNotification(body) {
  const message = body && body.message;
  if (!message || !message.data) throw new GoogleError('Not a Pub/Sub push message.', 400, 'GOOGLE_INVALID');
  let n;
  try { n = JSON.parse(Buffer.from(String(message.data), 'base64').toString('utf8')); } catch (e) { throw new GoogleError('Unreadable notification.', 400, 'GOOGLE_INVALID'); }
  if (n.packageName && n.packageName !== packageName()) throw new GoogleError('Notification is for a different app.', 400, 'GOOGLE_WRONG_APP');
  const messageId = String(message.messageId || message.message_id || '');
  if (messageId && db().prepare('SELECT 1 FROM google_notifications WHERE message_id = ?').get(messageId)) return { state: 'duplicate' };

  let type = 'unknown';
  let token = null;
  let outcome = { state: 'ignored' };
  if (n.testNotification) {
    type = 'TEST';
    outcome = { state: 'test' };
    console.log('[Google Play] test notification received — Real-time developer notifications are reaching this server');
  } else if (n.subscriptionNotification) {
    const s = n.subscriptionNotification;
    type = SUB_TYPES[Number(s.notificationType)] || 'SUBSCRIPTION_' + s.notificationType;
    token = s.purchaseToken;
    outcome = await subscriptionEvent(type, s.purchaseToken);
  } else if (n.oneTimeProductNotification) {
    const o = n.oneTimeProductNotification;
    type = Number(o.notificationType) === 1 ? 'ONE_TIME_PRODUCT_PURCHASED' : 'ONE_TIME_PRODUCT_CANCELED';
    token = o.purchaseToken;
    if (type === 'ONE_TIME_PRODUCT_PURCHASED') outcome = await packEvent(o.sku, o.purchaseToken);
  } else if (n.voidedPurchaseNotification) {
    const v = n.voidedPurchaseNotification;
    type = 'VOIDED';
    token = v.purchaseToken;
    outcome = await voidedEvent(v);
  }
  // Only a notification that was dealt with is remembered: one that threw is
  // answered 5xx, and Pub/Sub sends it again.
  if (messageId) {
    db().prepare('INSERT OR IGNORE INTO google_notifications (message_id, type, purchase_token, outcome) VALUES (?, ?, ?, ?)')
      .run(messageId, type, token ? String(token).slice(0, 512) : null, outcome && outcome.state ? outcome.state : null);
  }
  return { ...outcome, type };
}

// A pack bought while the app was away (a pending payment that cleared, or a
// purchase whose reply never reached the server).
async function packEvent(sku, token) {
  const p = product(sku);
  if (!p || p.kind !== 'credits') return { state: 'ignored' };
  if (recorded(token)) return { state: 'already' };
  const purchase = await fetchPack(p.id, token);
  if (purchase.state !== 'purchased') return { state: purchase.state };
  if (purchase.test && !testAllowed()) return { state: 'test_off' };
  const owner = ownerOf(purchase, null);
  if (!owner.user) return unmatched(purchase, p);
  const out = grantCredits(purchase, owner.user, p, 'notification');
  await settleWithGoogle(purchase, p);
  return out;
}

async function subscriptionEvent(type, token) {
  const purchase = await fetchSubscription(token);
  const p = product(purchase.productId);
  if (!p || p.kind !== 'subscription') return { state: 'ignored' };
  if (purchase.test && !testAllowed()) return { state: 'test_off' };
  const owner = ownerOf(purchase, null);
  if (!owner.user) return unmatched(purchase, p);
  const before = userById(owner.user.id) || owner.user;
  const out = applySubscription(purchase, owner.user, p, { revoked: type === 'REVOKED' });
  if (['started', 'renewed'].includes(out.state)) await settleWithGoogle(purchase, p);
  tellPeople(type, purchase, before, out);
  return out;
}

async function voidedEvent(v) {
  const row = recorded(v.purchaseToken);
  if (!row) return { state: 'unknown' };
  if (row.kind === 'credits') return refundCredits(row.purchase_token);
  referralRefund(row.purchase_token, v.orderId);
  const user = userById(row.user_id);
  if (!user) return { state: 'unknown' };
  const before = user;
  const p = product(row.product_id) || { id: row.product_id, plan: row.plan, interval: row.interval, kind: 'subscription', name: row.product_id };
  const out = applySubscription({ token: row.purchase_token, orderId: row.order_id, test: !!row.test, state: row.state, expiresAt: Date.parse(row.expires_at || '') || 0, linkedToken: row.linked_purchase_token }, user, p, { revoked: true });
  tellPeople('REVOKED', { token: row.purchase_token, test: !!row.test }, before, out);
  return out;
}

// Emails for the admin and, on a failed renewal, the customer (maxNotices.js).
// Starts are emailed by applySubscription; this covers what happens after.
function tellPeople(type, purchase, before, out) {
  try {
    const notices = require('./maxNotices');
    const sandbox = !!purchase.test;
    const user = userById(before.id) || before;
    const holds = before.max_subscription_id === subId(purchase.token);
    if (type === 'CANCELED' && holds && out && out.state === 'renewed') {
      notices.cancelled({ user, endsAt: purchase.expiresAt ? new Date(purchase.expiresAt).toISOString() : null, source: 'google', sandbox });
    } else if (type === 'RESTARTED' && holds) {
      notices.resumed({ user, sandbox });
    } else if ((type === 'IN_GRACE_PERIOD' || type === 'ON_HOLD') && holds) {
      notices.paymentFailed({ user, provider: 'google', key: String(purchase.token).slice(0, 64) + ':' + String(purchase.expiresAt || ''), subscriptionId: subId(purchase.token).slice(0, 80), sandbox });
    } else if (type === 'RECOVERED' || type === 'RENEWED') {
      notices.paymentRecovered({ user, sandbox });
    }
    if (out && out.state === 'ended') {
      const why = type === 'REVOKED' ? 'refund' : type === 'ON_HOLD' ? 'payment' : null;
      if (why || !before.max_plan_cancels_at) notices.ended({ user, why: why || 'canceled', sandbox });
      notices.planEnded({ user, sandbox });
    }
  } catch (e) { console.error('[Google Play] notices failed:', e.message); }
}

function unmatched(purchase, p) {
  console.error(`[Google Play] ${p.id} (order ${purchase.orderId || '?'}) names no account we know`);
  notifyAdmin({ type: 'google_unmatched', title: 'Google Play purchase not matched to an account', detail: `${p.name} — order ${purchase.orderId || 'not given'}`, icon: 'alert' });
  mailAdmin('Google Play purchase NOT matched to an account', [
    `Google reported ${p.name} (order ${purchase.orderId || 'not given'}) but it names no AI QS account.`,
    'It will apply itself if the buyer opens the Android app signed in. If they contact you, ask which email they use in the app.',
  ]);
  return { state: 'unmatched' };
}

// For the Plans page: the Google Play subscription this account has now, so
// a plan change in the app replaces it instead of adding a second one.
function currentSubscription(user) {
  const id = user && user.max_subscription_id ? String(user.max_subscription_id) : '';
  if (!id.startsWith('google:') || !plans.isSubscribed(user)) return null;
  const token = id.slice('google:'.length);
  const row = recorded(token);
  return row ? { purchase_token: token, product_id: row.product_id } : null;
}

module.exports = {
  catalogue, products, product, enabled, testAllowed, packageName, serviceAccount,
  verify, processFromApp, handleNotification, applySubscription, grantCredits, refundCredits, currentSubscription,
  GoogleError, _setFetch,
};
