// ═══════════════════════════════════════════════════════════════════════════════
// Referrals and affiliates — server/referrals.js
//
// One link per account (aiqs-portal…/r/CODE). A builder who signs up through
// it gets their free first BoQ as a gift from the person who sent it. What the
// sender earns depends on who they are when the friend joins:
//
//   a customer      free jobs (BoQ credits), on the friend's first qualifying
//                   purchase only (a 5/10/20-job pack, a yearly MAX package, or
//                   a monthly one once its 2nd payment is taken). A single BoQ
//                   earns nothing.
//   an affiliate    cash: a share (20%) of the cash collected from the
//                   friend, packs and MAX, for their first 12 months. Cash
//                   collected is what we keep, before VAT: a card payment
//                   less the VAT in it and Stripe's fee (read from Stripe;
//                   estimated until it can be), an App Store / Google Play
//                   sale less the VAT the store deducts and its commission.
//                   Paid out by Stripe Connect transfer when the admin
//                   presses Pay.
//
// Every reward is held first (jobs 14 days, cash 30) and voided if the payment
// behind it is refunded inside that time. A refund after cash was paid out
// books a negative line that comes off the next payout. A friend counts once,
// for one referrer, and only while their account is new (30 days) and has
// paid for nothing.
//
// Payments arrive from four places and are recorded here by one call each:
//   Stripe checkout / invoice.paid   stripe-webhook.js
//   App Store                        appleIap.js
//   Google Play                      googlePlay.js
//   a pack paid before the account   pendingCredits.js
//
// Tables (created here):
//   referral_codes      the one code for each account
//   referral_visits     landing-page opens per code per day
//   referrals           friend → referrer, with how it was made and a flag
//   referral_payments   the friend's payments, once each (payment_ref)
//   referral_rewards    what each referrer has earned: jobs or cash
//   affiliates          applications and approved affiliates
//   affiliate_payouts   Stripe transfers to affiliates
//
// The numbers live in app_settings (ref_*) so the admin can tune them.
// ═══════════════════════════════════════════════════════════════════════════════

const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const db = require('./database');

const DAY = 24 * 60 * 60 * 1000;
const TERMS_VERSION = '2026-12';

// ── Schema ───────────────────────────────────────────────────────────────────
function ensureSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS referral_codes (
      user_id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS referral_visits (
      code TEXT NOT NULL,
      day TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (code, day)
    );
    CREATE TABLE IF NOT EXISTS referrals (
      id TEXT PRIMARY KEY,
      referrer_id TEXT NOT NULL,
      referred_id TEXT NOT NULL UNIQUE,
      code TEXT NOT NULL,
      source TEXT,
      reward_type TEXT NOT NULL DEFAULT 'jobs',
      status TEXT NOT NULL DEFAULT 'active',
      flag_reason TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      reviewed_at DATETIME,
      reviewed_by TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON referrals(referrer_id);
    CREATE TABLE IF NOT EXISTS referral_payments (
      id TEXT PRIMARY KEY,
      referral_id TEXT NOT NULL,
      payment_ref TEXT NOT NULL UNIQUE,
      refund_ref TEXT,
      source TEXT,
      kind TEXT,
      plan TEXT,
      interval TEXT,
      credits INTEGER DEFAULT 0,
      amount_pence INTEGER DEFAULT 0,
      base_pence INTEGER DEFAULT 0,
      net_source TEXT,
      currency TEXT,
      paid_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      refunded_at DATETIME,
      refunded_pence INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_referral_payments_referral ON referral_payments(referral_id);
    CREATE INDEX IF NOT EXISTS idx_referral_payments_refund ON referral_payments(refund_ref);
    CREATE TABLE IF NOT EXISTS referral_rewards (
      id TEXT PRIMARY KEY,
      referral_id TEXT NOT NULL,
      referrer_id TEXT NOT NULL,
      type TEXT NOT NULL,
      jobs INTEGER DEFAULT 0,
      amount_pence INTEGER DEFAULT 0,
      reason TEXT,
      payment_ref TEXT,
      status TEXT NOT NULL DEFAULT 'held',
      hold_until DATETIME,
      review_reason TEXT,
      granted_at DATETIME,
      paid_at DATETIME,
      payout_id TEXT,
      void_reason TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_referral_rewards_referrer ON referral_rewards(referrer_id, status);
    CREATE INDEX IF NOT EXISTS idx_referral_rewards_payment ON referral_rewards(payment_ref);
    CREATE TABLE IF NOT EXISTS affiliates (
      user_id TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'pending',
      applied_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      reviewed_at DATETIME,
      reviewed_by TEXT,
      website TEXT,
      audience TEXT,
      how_promote TEXT,
      notes TEXT,
      stripe_account_id TEXT,
      stripe_ready INTEGER DEFAULT 0,
      commission_pct REAL,
      terms_accepted_at DATETIME,
      terms_version TEXT
    );
    CREATE TABLE IF NOT EXISTS affiliate_payouts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      amount_pence INTEGER NOT NULL,
      currency TEXT DEFAULT 'gbp',
      stripe_transfer_id TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      error TEXT,
      created_by TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);
}
ensureSchema();
// Added after the first version of the table.
try { db.exec('ALTER TABLE referral_payments ADD COLUMN net_source TEXT'); } catch (e) { /* already there */ }
// Which Stripe mode an affiliate's Connect account (and each payout) belongs
// to, so an account made with test money is never sent live money.
try { db.exec('ALTER TABLE affiliates ADD COLUMN stripe_mode TEXT'); } catch (e) { /* already there */ }
try { db.exec('ALTER TABLE affiliate_payouts ADD COLUMN mode TEXT'); } catch (e) { /* already there */ }

// ── Settings ─────────────────────────────────────────────────────────────────
// Jobs the referrer earns for the friend's first qualifying purchase, and the
// rules around them. Cash settings are for approved affiliates.
const SETTINGS = {
  ref_jobs_pack5: { label: 'Free jobs when the friend buys a 5-job pack', value: 1, min: 0, max: 20 },
  ref_jobs_pack10: { label: 'Free jobs when the friend buys a 10-job pack', value: 2, min: 0, max: 20 },
  ref_jobs_pack20: { label: 'Free jobs when the friend buys a 20-job pack', value: 4, min: 0, max: 40 },
  ref_jobs_max_month: { label: 'Free jobs for MAX monthly (after the 2nd payment)', value: 1, min: 0, max: 20 },
  ref_jobs_max_year: { label: 'Free jobs for MAX yearly', value: 2, min: 0, max: 20 },
  ref_jobs_maxvis_month: { label: 'Free jobs for MAX + Visualiser monthly (after the 2nd payment)', value: 1, min: 0, max: 20 },
  ref_jobs_maxvis_year: { label: 'Free jobs for MAX + Visualiser yearly', value: 3, min: 0, max: 20 },
  ref_jobs_hold_days: { label: 'Days free jobs are held before they land', value: 14, min: 0, max: 90 },
  ref_jobs_monthly_cap: { label: 'Most free jobs one person can earn in a month (more goes to review)', value: 20, min: 1, max: 500 },
  ref_cash_pct: { label: 'Affiliate commission, % of the cash collected (after VAT and payment fees)', value: 20, min: 0, max: 50, decimals: true },
  ref_cash_months: { label: 'Months an affiliate earns on each customer', value: 12, min: 1, max: 60 },
  ref_cash_hold_days: { label: 'Days commission is held before it can be paid', value: 30, min: 0, max: 120 },
  ref_min_payout_pence: { label: 'Smallest payout, in pence', value: 2500, min: 100, max: 100000 },
  ref_apple_keep_pct: { label: 'App Store: % of the price (ex VAT) Apple pays us after its commission', value: 85, min: 0, max: 100, decimals: true },
  ref_google_keep_pct: { label: 'Google Play: % of the price (ex VAT) Google pays us after its fee', value: 85, min: 0, max: 100, decimals: true },
  ref_vat_pct: { label: 'VAT taken off card and app store payments before commission, %', value: 20, min: 0, max: 30, decimals: true },
  ref_stripe_fee_pct: { label: "Stripe fee estimate (until Stripe's real fee is read), %", value: 1.5, min: 0, max: 10, decimals: true },
  ref_stripe_fee_fixed_pence: { label: 'Stripe fee estimate, fixed part in pence', value: 20, min: 0, max: 500 },
  ref_attach_days: { label: 'Days after sign-up a referral code can still be added', value: 30, min: 0, max: 365 },
};

function setting(key) {
  const spec = SETTINGS[key];
  if (!spec) throw new Error('Unknown referral setting ' + key);
  try {
    const r = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key);
    if (r && r.value != null && r.value !== '') {
      const n = Number(r.value);
      if (Number.isFinite(n)) return n;
    }
  } catch (e) { /* fall through */ }
  return spec.value;
}

function allSettings() {
  return Object.entries(SETTINGS).map(([key, s]) => ({ key, label: s.label, value: setting(key), default: s.value, min: s.min, max: s.max, step: s.decimals ? 0.01 : 1 }));
}

function writeSetting(key, value, actorId) {
  const spec = SETTINGS[key];
  if (!spec) throw new Error('Unknown setting ' + key);
  let n = Number(value);
  if (!Number.isFinite(n)) throw new Error(key + ' must be a number');
  n = Math.max(spec.min, Math.min(spec.max, n));
  n = spec.decimals ? Math.round(n * 100) / 100 : Math.round(n);
  db.prepare(
    'INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP) '
    + 'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP'
  ).run(key, String(n), actorId || null);
  return n;
}

// The reward table as the customer sees it (no prices: the app shows it too).
function rewardTable() {
  return [
    { verb: 'buy', buys: 'a 5-job pack', jobs: setting('ref_jobs_pack5') },
    { verb: 'buy', buys: 'a 10-job pack', jobs: setting('ref_jobs_pack10') },
    { verb: 'buy', buys: 'a 20-job pack', jobs: setting('ref_jobs_pack20') },
    { verb: 'join', buys: 'MAX monthly', jobs: setting('ref_jobs_max_month'), note: 'after their 2nd payment' },
    { verb: 'join', buys: 'MAX yearly', jobs: setting('ref_jobs_max_year') },
    { verb: 'join', buys: 'MAX + Visualiser monthly', jobs: setting('ref_jobs_maxvis_month'), note: 'after their 2nd payment' },
    { verb: 'join', buys: 'MAX + Visualiser yearly', jobs: setting('ref_jobs_maxvis_year') },
  ];
}

// GBP list prices in pence, for App Store / Google Play sales (their amounts
// come in the buyer's currency and before the store's fee).
const LIST_PENCE = {
  pack: { 1: 15000, 5: 34900, 10: 58000, 20: 98000 },
  max: { month: 5900, year: 59000 },
  max_visualiser: { month: 7900, year: 79000 },
};
function listPence({ kind, credits, plan, interval }) {
  if (kind === 'pack') return LIST_PENCE.pack[credits] || 0;
  return (LIST_PENCE[plan] && LIST_PENCE[plan][interval]) || 0;
}

// ── Helpers ──────────────────────────────────────────────────────────────────
const nowIso = () => new Date().toISOString();
// A payment that still stands: never refunded, or only refunded in part.
const LIVE_PAYMENT = '(refunded_at IS NULL OR COALESCE(refunded_pence, amount_pence) < amount_pence)';
const plusDays = (days, from) => new Date((from ? Date.parse(from) : Date.now()) + days * DAY).toISOString();
const userById = (id) => (id ? db.prepare('SELECT * FROM users WHERE id = ?').get(id) || null : null);

function portalUrl() {
  return String(process.env.PORTAL_URL || process.env.PORTAL_BASE_URL || 'https://aiqs-portal.onrender.com').replace(/\/+$/, '');
}

// "Dave" — what the landing page and emails call someone. Never a surname.
function firstName(u) {
  const n = String((u && u.full_name) || '').trim().split(/\s+/)[0];
  return n || 'A builder';
}
// "Dave S." — how a referrer sees the people they brought in.
function shortName(u) {
  const parts = String((u && u.full_name) || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'A builder';
  return parts.length > 1 ? parts[0] + ' ' + parts[parts.length - 1][0].toUpperCase() + '.' : parts[0];
}

function normaliseCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20);
}

// An email address reduced to the mailbox it reaches: gmail ignores dots and
// anything after a plus; most providers ignore "+tag".
const FREE_PROVIDERS = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'hotmail.co.uk', 'live.com', 'live.co.uk', 'yahoo.com', 'yahoo.co.uk', 'icloud.com', 'me.com', 'aol.com', 'protonmail.com', 'proton.me', 'btinternet.com', 'sky.com', 'virginmedia.com', 'talktalk.net', 'mail.com', 'zoho.com', 'gmx.com', 'msn.com', 'ymail.com']);
function canonicalEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  const at = e.lastIndexOf('@');
  if (at < 1) return e;
  let local = e.slice(0, at);
  let domain = e.slice(at + 1);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  local = local.split('+')[0];
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  return local + '@' + domain;
}
const emailDomain = (email) => String(email || '').trim().toLowerCase().split('@')[1] || '';
const phoneKey = (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length >= 9 ? d.slice(-9) : ''; };
const companyKey = (c) => String(c || '').toLowerCase().replace(/\b(ltd|limited|llp|plc|the|and|co|uk)\b/g, '').replace(/[^a-z0-9]/g, '');

// ── Codes ────────────────────────────────────────────────────────────────────
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O
function makeCode(user) {
  const base = String((user && user.full_name) || '').toUpperCase().replace(/[^A-Z]/g, '').replace(/[IO]/g, '').slice(0, 6);
  for (let i = 0; i < 40; i++) {
    const stem = base.length >= 3 ? base : base + Array.from(crypto.randomBytes(3 - base.length), (b) => CODE_LETTERS[b % CODE_LETTERS.length]).join('');
    const tail = i < 20 ? String(crypto.randomInt(10, 100)) : String(crypto.randomInt(100, 10000));
    const code = stem + tail;
    if (!db.prepare('SELECT 1 FROM referral_codes WHERE code = ?').get(code)) return code;
  }
  return 'AQ' + crypto.randomBytes(5).toString('hex').toUpperCase();
}

// The account's code, made the first time it is asked for.
function codeFor(userId) {
  const row = db.prepare('SELECT code FROM referral_codes WHERE user_id = ?').get(userId);
  if (row) return row.code;
  const user = userById(userId);
  if (!user) return null;
  const code = makeCode(user);
  db.prepare('INSERT OR IGNORE INTO referral_codes (user_id, code) VALUES (?, ?)').run(userId, code);
  return db.prepare('SELECT code FROM referral_codes WHERE user_id = ?').get(userId).code;
}

function linkFor(code) {
  return portalUrl() + '/r/' + encodeURIComponent(code);
}

function ownerOfCode(code) {
  const c = normaliseCode(code);
  if (!c) return null;
  const row = db.prepare('SELECT user_id FROM referral_codes WHERE code = ?').get(c);
  const u = row && userById(row.user_id);
  if (!u || u.suspended || u.role === 'system') return null;
  return u;
}

// Who sent a job in, for the office: the new-drawings email and the
// Submissions inbox. A website enquiry carries the code the sender typed or
// kept from a link (code, plus their email); a portal job comes from an
// account that may already be linked (userId). Returns null when there is no
// referral, else:
//   { code, kind: 'affiliate' | 'customer' | 'unknown' | 'own_code',
//     name, email,      the referrer, when the code is known
//     linked }          true once the customer's account is tied to them
function referralForJob({ code, userId, email } = {}) {
  const describe = (referrer, c, linked) => ({
    code: c,
    kind: isApprovedAffiliate(referrer.id) ? 'affiliate' : 'customer',
    name: referrer.full_name || referrer.email,
    email: referrer.email,
    linked,
  });
  const linkedTo = (customerId) => {
    const r = customerId && db.prepare("SELECT referrer_id, code FROM referrals WHERE referred_id = ? AND status != 'void'").get(customerId);
    const referrer = r && userById(r.referrer_id);
    return referrer ? describe(referrer, r.code, true) : null;
  };

  const viaAccount = linkedTo(userId);
  if (viaAccount) return viaAccount;
  const c = normaliseCode(code);
  if (!c) return null;
  // A website sender whose portal account (made from the enquiry, or one
  // they already had) is now linked.
  const account = email && db.prepare("SELECT id FROM users WHERE LOWER(email) = ? AND role != 'system'").get(String(email).trim().toLowerCase());
  const viaEmail = account && linkedTo(account.id);
  if (viaEmail) return viaEmail;
  const referrer = ownerOfCode(c);
  if (!referrer) return { code: c, kind: 'unknown', name: null, email: null, linked: false };
  if (email && canonicalEmail(referrer.email) === canonicalEmail(email)) {
    return { code: c, kind: 'own_code', name: referrer.full_name || referrer.email, email: referrer.email, linked: false };
  }
  // Someone who has paid before cannot be linked (attach refuses them).
  const existing = account && userById(account.id);
  return { ...describe(referrer, c, false), already_customer: !!(existing && hasPaid(existing)) };
}

// What the landing page shows for a code: who sent it, or nothing.
function lookup(code) {
  const u = ownerOfCode(code);
  if (!u) return { valid: false };
  return { valid: true, code: normaliseCode(code), name: firstName(u), company: u.company || null };
}

function recordVisit(code) {
  const c = normaliseCode(code);
  if (!c || !ownerOfCode(c)) return false;
  const day = nowIso().slice(0, 10);
  db.prepare('INSERT INTO referral_visits (code, day, count) VALUES (?, ?, 1) ON CONFLICT(code, day) DO UPDATE SET count = count + 1').run(c, day);
  return true;
}

// ── Affiliates (status only; the workflow is further down) ──────────────────
function affiliateRow(userId) {
  return db.prepare('SELECT * FROM affiliates WHERE user_id = ?').get(userId) || null;
}
function isApprovedAffiliate(userId) {
  const a = affiliateRow(userId);
  return !!(a && a.status === 'approved');
}
function commissionPct(userId) {
  const a = affiliateRow(userId);
  if (a && a.commission_pct != null && Number.isFinite(Number(a.commission_pct))) return Number(a.commission_pct);
  return setting('ref_cash_pct');
}

// ── Notifications ────────────────────────────────────────────────────────────
function bell({ type, title, detail, icon, link }) {
  try {
    db.prepare('INSERT INTO notifications (id, type, title, detail, icon, link) VALUES (?, ?, ?, ?, ?, ?)')
      .run(uuidv4(), type, title, detail || null, icon || 'gift', link || '/admin?tab=referrals');
  } catch (e) {
    try { require('./routes').notifyAdmin({ type, title, detail, icon }); } catch (e2) { /* bell only */ }
  }
}
function mail(to, subject, heading, paragraphs, cta) {
  if (!to || process.env.NODE_ENV === 'test') return;
  try {
    const mailer = require('./mailer');
    mailer.sendMail({ platform: true, type: 'referral', to, subject, heading, paragraphs, ...(cta || {}) }).catch(() => {});
  } catch (e) { /* email only */ }
}
function push(userId, title, body, path) {
  if (process.env.NODE_ENV === 'test') return;
  try { require('./pushNotifications').sendToUser(userId, { title, body, path }).catch(() => {}); } catch (e) { /* push only */ }
}
function adminEmail() {
  try { return require('./creditNotifications').ADMIN_EMAIL; } catch (e) { return process.env.ADMIN_EMAIL || null; }
}
function logActivity(user, eventType, text) {
  try { require('./activityRoutes').logActivity({ event_type: eventType, title: (user.full_name || user.email) + ' — ' + text, user_id: user.id, user_name: user.full_name, user_email: user.email }); } catch (e) { /* audit only */ }
}

// ── Attribution ──────────────────────────────────────────────────────────────
// Has this account paid for anything yet? A friend who already buys from us is
// not a new customer for anyone.
function hasPaid(user) {
  if (db.prepare("SELECT 1 FROM usage_log WHERE user_id = ? AND action = 'doc_paid' LIMIT 1").get(user.id)) return true;
  if (user.max_plan && ['active', 'past_due'].includes(String(user.max_plan_status || ''))) return true;
  return false;
}

// Reasons the admin should look before anything is earned. Returns null when
// nothing looks odd.
function flagsFor(referrer, friend) {
  const out = [];
  const dA = emailDomain(referrer.email);
  const dB = emailDomain(friend.email);
  if (dA && dA === dB && !FREE_PROVIDERS.has(dA)) out.push('same company email domain (' + dA + ')');
  const pA = phoneKey(referrer.phone);
  if (pA && pA === phoneKey(friend.phone)) out.push('same phone number');
  const cA = companyKey(referrer.company);
  if (cA && cA.length >= 3 && cA === companyKey(friend.company)) out.push('same company name');
  // Lots of friends in a short time.
  const recent = db.prepare("SELECT COUNT(*) AS n FROM referrals WHERE referrer_id = ? AND created_at >= datetime('now', '-1 day')").get(referrer.id).n;
  if (recent >= 5) out.push(recent + ' sign-ups through this link in 24 hours');
  return out.length ? out.join('; ') : null;
}

// Link a new account to the person whose code it came with.
//   source  'register' | 'google' | 'app' | 'website' | 'claim' | 'admin'
function createdMs(u) {
  const raw = String((u && u.created_at) || '');
  return Date.parse(raw.replace(' ', 'T') + (/Z|[+-]\d\d:?\d\d$/.test(raw) ? '' : 'Z'));
}

// Can this account still type in the code of whoever sent them? Yes while it
// is new (ref_attach_days), has not paid, and has no referrer yet. The same
// rules attach() applies, so the box only shows when adding a code can work.
function addCodeState(userId) {
  const u = userById(userId);
  if (!u || u.role === 'system' || u.role === 'admin') return { open: false };
  const ref = db.prepare('SELECT referrer_id, status FROM referrals WHERE referred_id = ?').get(userId);
  if (ref) return ref.status === 'void' ? { open: false } : { open: false, referred_by: firstName(userById(ref.referrer_id)) };
  const created = createdMs(u);
  const until = Number.isFinite(created) ? created + setting('ref_attach_days') * DAY : null;
  if (until != null && Date.now() > until) return { open: false };
  if (hasPaid(u)) return { open: false };
  return { open: true, until: until != null ? new Date(until).toISOString() : null };
}

// Returns { ok: true, referral } or { ok: false, reason }.
function attach({ userId, code, source }) {
  const c = normaliseCode(code);
  if (!c) return { ok: false, reason: 'no_code' };
  const friend = userById(userId);
  if (!friend || friend.role === 'system') return { ok: false, reason: 'no_user' };
  const referrer = ownerOfCode(c);
  if (!referrer) return { ok: false, reason: 'unknown_code' };
  if (referrer.id === friend.id) return { ok: false, reason: 'self' };
  if (canonicalEmail(referrer.email) === canonicalEmail(friend.email)) return { ok: false, reason: 'self' };
  if (db.prepare('SELECT 1 FROM referrals WHERE referred_id = ?').get(friend.id)) return { ok: false, reason: 'already_referred' };
  // The two cannot have referred each other.
  if (db.prepare('SELECT 1 FROM referrals WHERE referrer_id = ? AND referred_id = ?').get(friend.id, referrer.id)) return { ok: false, reason: 'circular' };
  const created = createdMs(friend);
  if (Number.isFinite(created) && source !== 'admin' && Date.now() - created > setting('ref_attach_days') * DAY) return { ok: false, reason: 'too_late' };
  if (source !== 'admin' && hasPaid(friend)) return { ok: false, reason: 'already_customer' };

  const flag = flagsFor(referrer, friend);
  const rewardType = isApprovedAffiliate(referrer.id) ? 'cash' : 'jobs';
  const id = uuidv4();
  try {
    db.prepare('INSERT INTO referrals (id, referrer_id, referred_id, code, source, reward_type, status, flag_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, referrer.id, friend.id, c, source || null, rewardType, flag ? 'flagged' : 'active', flag);
  } catch (e) {
    return { ok: false, reason: 'already_referred' };
  }
  const referral = db.prepare('SELECT * FROM referrals WHERE id = ?').get(id);

  logActivity(friend, 'referral_joined', 'joined with ' + (referrer.full_name || referrer.email) + "'s referral link (" + c + ')');
  if (flag) {
    bell({ type: 'referral_flagged', title: 'Referral to check: ' + (friend.full_name || friend.email), detail: (referrer.full_name || referrer.email) + ' → ' + friend.email + ': ' + flag, icon: 'alert' });
  }
  const who = shortName(friend);
  const earn = rewardType === 'cash'
    ? 'You earn ' + commissionPct(referrer.id) + '% of the cash we collect from them (after VAT and payment fees) for their first ' + setting('ref_cash_months') + ' months.'
    : 'When they buy a job pack or a MAX package, free jobs land on your account.';
  mail(referrer.email, who + ' joined AI QS with your link', who + ' joined with your link', [
    who + ' has just created an AI QS account using your referral link. Their first BoQ is free, from you.',
    earn,
  ], { ctaText: rewardType === 'cash' ? 'Open your affiliate dashboard' : 'See your referrals', ctaUrl: portalUrl() + (rewardType === 'cash' ? '/affiliate' : '/refer') });
  push(referrer.id, who + ' joined with your link', earn, rewardType === 'cash' ? '/affiliate' : '/refer');
  return { ok: true, referral };
}

// ── Payments and rewards ─────────────────────────────────────────────────────
function jobsForPack(credits) {
  if (credits >= 20) return { jobs: setting('ref_jobs_pack20'), what: '20-job pack' };
  if (credits >= 10) return { jobs: setting('ref_jobs_pack10'), what: '10-job pack' };
  if (credits >= 5) return { jobs: setting('ref_jobs_pack5'), what: '5-job pack' };
  return { jobs: 0, what: credits + '-job purchase' };
}
function planName(plan) {
  return plan === 'max_visualiser' ? 'MAX + Visualiser' : 'MAX';
}

// Free jobs earned in the current calendar month (held, waiting or landed).
function jobsThisMonth(referrerId) {
  return db.prepare("SELECT COALESCE(SUM(jobs), 0) AS n FROM referral_rewards WHERE referrer_id = ? AND type = 'jobs' AND status IN ('held','review','granted') AND created_at >= ?")
    .get(referrerId, nowIso().slice(0, 7) + '-01').n;
}

function insertReward(r) {
  const id = uuidv4();
  db.prepare(`INSERT INTO referral_rewards (id, referral_id, referrer_id, type, jobs, amount_pence, reason, payment_ref, status, hold_until, review_reason)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    id, r.referral_id, r.referrer_id, r.type, r.jobs || 0, r.amount_pence || 0, r.reason || null, r.payment_ref || null,
    r.status || 'held', r.hold_until || null, r.review_reason || null,
  );
  return db.prepare('SELECT * FROM referral_rewards WHERE id = ?').get(id);
}

// The jobs reward for a customer referrer, on the friend's first qualifying
// purchase. Returns the reward row or null.
function jobsReward(referral, payment) {
  if (db.prepare("SELECT 1 FROM referral_rewards WHERE referral_id = ? AND type = 'jobs' AND status != 'void' LIMIT 1").get(referral.id)) return null;
  let jobs = 0;
  let reason = '';
  if (payment.kind === 'pack') {
    const r = jobsForPack(payment.credits || 0);
    jobs = r.jobs;
    reason = shortName(userById(referral.referred_id)) + ' bought a ' + r.what;
  } else if (payment.kind === 'subscription') {
    const key = (payment.plan === 'max_visualiser' ? 'ref_jobs_maxvis_' : 'ref_jobs_max_') + (payment.interval === 'year' ? 'year' : 'month');
    if (payment.interval !== 'year') {
      const paid = db.prepare("SELECT COUNT(*) AS n FROM referral_payments WHERE referral_id = ? AND kind = 'subscription' AND interval = 'month' AND amount_pence > 0 AND " + LIVE_PAYMENT).get(referral.id).n;
      if (paid < 2) return null;
    }
    jobs = setting(key);
    reason = shortName(userById(referral.referred_id)) + ' is on ' + planName(payment.plan) + ' (' + (payment.interval === 'year' ? 'yearly' : 'monthly') + ')';
  }
  if (!(jobs > 0)) return null;

  let status = 'held';
  let review = null;
  if (referral.status === 'flagged') { status = 'review'; review = referral.flag_reason || 'referral flagged'; }
  else if (jobsThisMonth(referral.referrer_id) + jobs > setting('ref_jobs_monthly_cap')) { status = 'review'; review = 'over the monthly limit of ' + setting('ref_jobs_monthly_cap') + ' free jobs'; }
  const reward = insertReward({
    referral_id: referral.id, referrer_id: referral.referrer_id, type: 'jobs', jobs, reason, payment_ref: payment.payment_ref,
    status, hold_until: plusDays(setting('ref_jobs_hold_days')), review_reason: review,
  });
  if (status === 'review') {
    bell({ type: 'referral_review', title: 'Referral reward to check: ' + jobs + ' free job' + (jobs === 1 ? '' : 's'), detail: reason + ' — ' + review, icon: 'alert' });
  }
  return reward;
}

// Commission for an affiliate referrer on one payment.
function cashReward(referral, payment) {
  const months = setting('ref_cash_months');
  const started = Date.parse(String(referral.created_at || '').replace(' ', 'T') + 'Z') || Date.now();
  const paidAt = Date.parse(payment.paid_at || '') || Date.now();
  if (paidAt > started + months * 30.44 * DAY) return null;
  if (!(payment.base_pence > 0)) return null;
  const pct = commissionPct(referral.referrer_id);
  const amount = Math.round(payment.base_pence * pct / 100);
  if (!(amount > 0)) return null;
  const affiliate = affiliateRow(referral.referrer_id);
  let status = 'held';
  let review = null;
  if (referral.status === 'flagged') { status = 'review'; review = referral.flag_reason || 'referral flagged'; }
  else if (!affiliate || affiliate.status !== 'approved') { status = 'review'; review = 'affiliate is ' + (affiliate ? affiliate.status : 'not set up'); }
  else if (payment.currency && String(payment.currency).toLowerCase() !== 'gbp' && payment.source === 'stripe') { status = 'review'; review = 'paid in ' + String(payment.currency).toUpperCase(); }
  return insertReward({
    referral_id: referral.id, referrer_id: referral.referrer_id, type: 'cash', amount_pence: amount,
    reason: cashReason(pct, payment), payment_ref: payment.payment_ref,
    status, hold_until: plusDays(setting('ref_cash_hold_days')), review_reason: review,
  });
}

// "20% of £343.56 collected from Jo B.'s 5-job pack"
function cashReason(pct, payment) {
  const referral = db.prepare('SELECT referred_id FROM referrals WHERE id = ?').get(payment.referral_id);
  const friend = referral ? userById(referral.referred_id) : null;
  const what = payment.kind === 'pack' ? (payment.credits || 0) + '-job pack' : planName(payment.plan) + ' ' + (payment.interval === 'year' ? 'yearly' : 'monthly');
  return pct + '% of ' + money(payment.base_pence) + ' collected from ' + shortName(friend) + "'s " + what;
}

const money = (p) => (p < 0 ? '-' : '') + '£' + (Math.abs(p) / 100).toFixed(2);

// The rate a cash reward was booked at ("20% of …"), else today's rate.
function rewardPct(r) {
  return Number((/^([\d.]+)%/.exec(r.reason || '') || [])[1]) || commissionPct(r.referrer_id);
}

// The VAT inside a VAT-inclusive amount, and an amount with its VAT taken out.
const vatIn = (amount) => Math.round(amount * setting('ref_vat_pct') / (100 + setting('ref_vat_pct')));
const exVat = (amount) => amount - vatIn(amount);

// Cash still collected from a payment once `refunded` (its total refunds, in
// the payment's currency) has gone back. A card refund comes out of what we
// collected (less the VAT it carries) and Stripe keeps its fee; a store sale
// shrinks in proportion.
function collectedAfterRefund(p, refunded) {
  const gbpCard = p.source === 'stripe' && (!p.currency || p.currency === 'gbp');
  if (gbpCard) return Math.max(0, p.base_pence - exVat(refunded));
  return p.amount_pence > 0 ? Math.max(0, Math.round(p.base_pence * (p.amount_pence - refunded) / p.amount_pence)) : 0;
}

// "Jo B.'s 20-job pack was part refunded (£490.00)"
function refundReason(payment, refunded, full) {
  const referral = db.prepare('SELECT referred_id FROM referrals WHERE id = ?').get(payment.referral_id);
  const friend = referral ? userById(referral.referred_id) : null;
  const what = payment.kind === 'pack' ? (payment.credits || 0) + '-job pack' : planName(payment.plan) + ' ' + (payment.interval === 'year' ? 'yearly' : 'monthly');
  return shortName(friend) + "'s " + what + (full ? ' was refunded' : ' was part refunded (' + money(refunded) + ')');
}

// The cash we keep from a payment, ex VAT, in GBP pence (see the top of
// this file). Prices are VAT-inclusive.
//   netPence   Stripe's own net (amount less its fee), when it is known
function cashCollected({ source, kind, credits, plan, interval, amount, currency, netPence }) {
  if (source === 'apple' || source === 'google') {
    const gbp = String(currency || '').toLowerCase() === 'gbp' && source === 'apple' ? amount : listPence({ kind, credits, plan, interval });
    const keep = setting(source === 'apple' ? 'ref_apple_keep_pct' : 'ref_google_keep_pct');
    return { base: Math.max(0, Math.round(exVat(gbp) * keep / 100)), net_source: source + '_estimate' };
  }
  if (netPence != null && Number.isFinite(Number(netPence))) return { base: Math.max(0, Math.round(Number(netPence)) - vatIn(amount)), net_source: 'stripe' };
  const fee = Math.round(amount * setting('ref_stripe_fee_pct') / 100) + setting('ref_stripe_fee_fixed_pence');
  return { base: Math.max(0, amount - fee - vatIn(amount)), net_source: 'estimate' };
}

// What one builder earns an affiliate, product by product, paying by card
// (after VAT and the Stripe fee estimate): the figures on the public page.
const EXAMPLES = [
  { key: 'pack5', label: '5-job pack', kind: 'pack', credits: 5 },
  { key: 'pack10', label: '10-job pack', kind: 'pack', credits: 10 },
  { key: 'pack20', label: '20-job pack', kind: 'pack', credits: 20 },
  { key: 'max_month', label: 'MAX monthly', kind: 'subscription', plan: 'max', interval: 'month' },
  { key: 'max_year', label: 'MAX yearly', kind: 'subscription', plan: 'max', interval: 'year' },
  { key: 'maxvis_month', label: 'MAX + Visualiser monthly', kind: 'subscription', plan: 'max_visualiser', interval: 'month' },
  { key: 'maxvis_year', label: 'MAX + Visualiser yearly', kind: 'subscription', plan: 'max_visualiser', interval: 'year' },
];
function earningsExamples() {
  const pct = setting('ref_cash_pct');
  const months = setting('ref_cash_months');
  return EXAMPLES.map(({ key, label, ...what }) => {
    const price = listPence(what);
    const collected = cashCollected({ source: 'stripe', ...what, amount: price, currency: 'gbp' }).base;
    const each = Math.round(collected * pct / 100);
    // A monthly plan pays every month of the window; a pack or a year once.
    const payments = what.interval === 'month' ? months : 1;
    return { key, label, price_pence: price, collected_pence: collected, commission_pence: each, payments, per_builder_pence: each * payments, monthly: what.interval === 'month' };
  });
}

// Record one of a referred customer's payments, once, and book what it earns.
//   ref         unique id for the payment ('stripe:cs:…', 'stripe:inv:…',
//               'apple:…', 'google:…')
//   refundRef   what a refund will name it by (a payment intent, a token)
//   kind        'pack' | 'subscription'
//   amountPence what was taken, in the currency's minor unit (0 = a free trial)
//   source      'stripe' | 'apple' | 'google'
// Returns { recorded, reward } — recorded false for a repeat or a customer
// nobody referred.
function recordPayment({ userId, ref, refundRef, kind, credits, plan, interval, amountPence, currency, source, paidAt, netPence }) {
  if (!userId || !ref) return { recorded: false };
  const referral = db.prepare("SELECT * FROM referrals WHERE referred_id = ? AND status != 'void'").get(userId);
  if (!referral) return { recorded: false };
  const amount = Math.max(0, Math.round(Number(amountPence) || 0));
  if (!(amount > 0)) return { recorded: false, reason: 'nothing_paid' };
  // What commission is worked on: the cash collected (cashCollected).
  const net = cashCollected({ source, kind, credits, plan, interval, amount, currency, netPence });
  const id = uuidv4();
  const info = db.prepare(`INSERT OR IGNORE INTO referral_payments (id, referral_id, payment_ref, refund_ref, source, kind, plan, interval, credits, amount_pence, base_pence, net_source, currency, paid_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    id, referral.id, String(ref), refundRef ? String(refundRef) : null, source || null, kind, plan || null, interval || null,
    credits || 0, amount, net.base, net.net_source, currency ? String(currency).toLowerCase() : null, paidAt || nowIso(),
  );
  if (!info.changes) return { recorded: false, reason: 'duplicate' };
  const payment = db.prepare('SELECT * FROM referral_payments WHERE id = ?').get(id);
  const reward = referral.reward_type === 'cash' ? cashReward(referral, payment) : jobsReward(referral, payment);
  // Commission on a card payment: swap the fee estimate for Stripe's own.
  if (reward && reward.type === 'cash' && net.net_source === 'estimate') settleSoon(payment.payment_ref);
  return { recorded: true, reward };
}

// Stripe's real net for a payment we recorded with an estimate: read the
// balance transaction (amount less Stripe's fee, in GBP) and put the
// commission on it, while the commission has not been paid. Returns the new
// net, or null when Stripe has not said (the estimate stands).
async function stripeNetFor(stripe, paymentRef, refundRef) {
  const m = /^stripe:(cs|inv):(.+)$/.exec(String(paymentRef || ''));
  let pi = refundRef && /^pi_/.test(refundRef) ? refundRef : null;
  let ch = refundRef && /^(ch|py)_/.test(refundRef) ? refundRef : null;
  if (!pi && !ch && m && m[1] === 'cs') {
    const sess = await stripe.checkout.sessions.retrieve(m[2]);
    pi = sess && (typeof sess.payment_intent === 'string' ? sess.payment_intent : sess.payment_intent && sess.payment_intent.id);
  }
  if (!pi && !ch && m && m[1] === 'inv') {
    const inv = await stripe.invoices.retrieve(m[2]);
    ch = inv && (typeof inv.charge === 'string' ? inv.charge : inv.charge && inv.charge.id);
    if (!ch) pi = inv && (typeof inv.payment_intent === 'string' ? inv.payment_intent : inv.payment_intent && inv.payment_intent.id);
  }
  let bt = null;
  if (ch) {
    const charge = await stripe.charges.retrieve(ch, { expand: ['balance_transaction'] });
    bt = charge && charge.balance_transaction;
  } else if (pi) {
    const intent = await stripe.paymentIntents.retrieve(pi, { expand: ['latest_charge.balance_transaction'] });
    bt = intent && intent.latest_charge && intent.latest_charge.balance_transaction;
  }
  if (!bt || typeof bt !== 'object' || String(bt.currency).toLowerCase() !== 'gbp' || !Number.isFinite(Number(bt.net))) return null;
  return Number(bt.net);
}

async function settleStripePayment(stripe, paymentRef) {
  const p = db.prepare('SELECT * FROM referral_payments WHERE payment_ref = ?').get(String(paymentRef));
  // A refund has already reworked the commission on what was collected: leave it.
  if (!p || p.source !== 'stripe' || p.net_source === 'stripe' || p.refunded_at) return null;
  const net = await stripeNetFor(stripe, p.payment_ref, p.refund_ref);
  if (net == null) return null;
  // Stripe's net still has the VAT in it.
  const base = Math.max(0, Math.round(net) - vatIn(p.amount_pence));
  db.prepare("UPDATE referral_payments SET base_pence = ?, net_source = 'stripe' WHERE id = ?").run(base, p.id);
  const fresh = { ...p, base_pence: base };
  for (const r of db.prepare("SELECT * FROM referral_rewards WHERE payment_ref = ? AND type = 'cash' AND status IN ('held','review','payable') AND amount_pence > 0 AND payout_id IS NULL").all(p.payment_ref)) {
    const pct = rewardPct(r);
    const amount = Math.round(base * pct / 100);
    db.prepare('UPDATE referral_rewards SET amount_pence = ?, reason = ? WHERE id = ?').run(amount, cashReason(pct, fresh), r.id);
  }
  return base;
}

// Every commission still on an estimate: try Stripe again (the sweep).
async function settleStripeEstimates(stripe, limit = 50) {
  const rows = db.prepare(`SELECT DISTINCT p.payment_ref FROM referral_payments p
    JOIN referral_rewards r ON r.payment_ref = p.payment_ref AND r.type = 'cash' AND r.status IN ('held','review','payable') AND r.payout_id IS NULL
    WHERE p.source = 'stripe' AND (p.net_source IS NULL OR p.net_source = 'estimate') AND p.refunded_at IS NULL LIMIT ?`).all(limit);
  let n = 0;
  for (const row of rows) {
    try { if (await settleStripePayment(stripe, row.payment_ref) != null) n++; } catch (e) { /* try again next sweep */ }
  }
  return n;
}

// Fire and forget from a webhook: settle one payment now if Stripe is set up.
function settleSoon(paymentRef) {
  if (process.env.NODE_ENV === 'test' || !process.env.STRIPE_SECRET_KEY) return;
  const p = db.prepare("SELECT 1 FROM referral_payments p JOIN referral_rewards r ON r.payment_ref = p.payment_ref AND r.type = 'cash' WHERE p.payment_ref = ?").get(String(paymentRef));
  if (!p) return;
  const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
  settleStripePayment(stripe, paymentRef).catch((e) => console.warn('[Referrals] Stripe fee not read yet for ' + paymentRef + ':', e.message));
}

// A payment was refunded (in full, or in part with refundedPence). Rewards it
// earned that are still held are voided (cash in part: reduced); free jobs
// already landed go to the admin; cash already paid books a clawback.
//   match  { ref } or { refundRef }
function voidPayment(match, { refundedPence, reason } = {}) {
  let payments = [];
  if (match.ref) payments = db.prepare('SELECT * FROM referral_payments WHERE payment_ref = ?').all(String(match.ref));
  if (!payments.length && match.refundRef) {
    payments = db.prepare('SELECT * FROM referral_payments WHERE refund_ref = ? ORDER BY paid_at DESC').all(String(match.refundRef));
    // A subscription token covers every renewal: the refund is the latest.
    if (payments.length > 1) payments = payments.slice(0, 1);
  }
  const out = { payments: payments.length, voided: 0, reduced: 0, clawed: 0, review: 0 };
  for (const p of payments) {
    const refunded = refundedPence != null ? Math.min(p.amount_pence, Math.max(0, Math.round(refundedPence))) : p.amount_pence;
    const full = refunded >= p.amount_pence;
    // Stripe sends the running total refunded, and resends events: a total
    // no bigger than the one already booked changes nothing.
    if (p.refunded_at && p.refunded_pence != null && refunded <= p.refunded_pence) continue;
    db.prepare('UPDATE referral_payments SET refunded_at = COALESCE(refunded_at, CURRENT_TIMESTAMP), refunded_pence = ? WHERE id = ?').run(refunded, p.id);
    const rewards = db.prepare("SELECT * FROM referral_rewards WHERE payment_ref = ? AND status != 'void' AND amount_pence >= 0").all(p.payment_ref);
    for (const r of rewards) {
      if (r.type === 'jobs') {
        if (r.status === 'held' || r.status === 'review') {
          db.prepare("UPDATE referral_rewards SET status = 'void', void_reason = ? WHERE id = ?").run(reason || 'payment refunded', r.id);
          out.voided++;
        } else if (r.status === 'granted') {
          db.prepare('UPDATE referral_rewards SET review_reason = ? WHERE id = ?').run('payment refunded after the free jobs landed', r.id);
          bell({ type: 'referral_refund', title: 'Refund after free jobs landed', detail: r.jobs + ' free job(s): ' + r.reason + '. Take them back by hand if you want to.', icon: 'alert' });
          out.review++;
        }
        continue;
      }
      // Cash: what the commission should now be, worked from the whole
      // payment and the total refunded so far.
      const pct = rewardPct(r);
      const left = full ? 0 : collectedAfterRefund(p, refunded);
      const keep = full ? 0 : Math.round(left * pct / 100);
      if (['held', 'review', 'payable'].includes(r.status)) {
        if (keep > 0) {
          db.prepare('UPDATE referral_rewards SET amount_pence = ?, reason = ? WHERE id = ?').run(keep, cashReason(pct, { ...p, base_pence: left }) + ' (after a ' + money(refunded) + ' refund)', r.id);
          out.reduced++;
        } else {
          db.prepare("UPDATE referral_rewards SET status = 'void', void_reason = ? WHERE id = ?").run(reason || 'payment refunded', r.id);
          out.voided++;
        }
      } else if (r.status === 'paid') {
        // Paid already: book what is owed back, less any earlier clawback.
        const clawed = -db.prepare("SELECT COALESCE(SUM(amount_pence), 0) AS n FROM referral_rewards WHERE payment_ref = ? AND referral_id = ? AND amount_pence < 0 AND status != 'void'").get(p.payment_ref + ':refund', r.referral_id).n;
        const owe = r.amount_pence - keep - clawed;
        if (owe > 0) {
          insertReward({
            referral_id: r.referral_id, referrer_id: r.referrer_id, type: 'cash', amount_pence: -owe,
            reason: refundReason(p, refunded, full), payment_ref: p.payment_ref + ':refund', status: 'payable', hold_until: nowIso(),
          });
          out.clawed++;
        }
      }
    }
  }
  return out;
}

// ── Holding period over: jobs land, cash becomes payable ────────────────────
function release({ now } = {}) {
  const at = now ? new Date(now).toISOString() : nowIso();
  const due = db.prepare("SELECT * FROM referral_rewards WHERE status = 'held' AND (hold_until IS NULL OR hold_until <= ?) ORDER BY created_at").all(at);
  const out = { granted: 0, payable: 0 };
  for (const r of due) {
    if (r.type === 'jobs') {
      const done = db.transaction(() => {
        const ch = db.prepare("UPDATE referral_rewards SET status = 'granted', granted_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'held'").run(r.id).changes;
        if (!ch) return false;
        db.prepare('UPDATE users SET bonus_docs = COALESCE(bonus_docs, 0) + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(r.jobs, r.referrer_id);
        return true;
      })();
      if (!done) continue;
      out.granted++;
      const u = userById(r.referrer_id);
      if (u) {
        const n = r.jobs + ' free job' + (r.jobs === 1 ? '' : 's');
        logActivity(u, 'referral_reward', n + ' earned — ' + r.reason);
        mail(u.email, "You've earned " + n, "You've earned " + n, [
          r.reason + ', so ' + n + (r.jobs === 1 ? ' is' : ' are') + ' now on your account. Thank you for sending them our way.',
          'Use ' + (r.jobs === 1 ? 'it' : 'them') + ' like any other BoQ credit: send us your next set of drawings.',
        ], { ctaText: 'Send drawings', ctaUrl: portalUrl() + '/submit-drawings' });
        push(u.id, "You've earned " + n, r.reason + '. ' + (r.jobs === 1 ? "It's" : "They're") + ' on your account now.', '/refer');
      }
    } else if (r.type === 'cash') {
      const ch = db.prepare("UPDATE referral_rewards SET status = 'payable' WHERE id = ? AND status = 'held'").run(r.id).changes;
      if (ch) out.payable++;
    }
  }
  return out;
}

let sweepTimer = null;
function start() {
  if (sweepTimer || process.env.NODE_ENV === 'test') return;
  const run = async () => {
    if (process.env.STRIPE_SECRET_KEY) {
      try { await settleStripeEstimates(require('stripe')(process.env.STRIPE_SECRET_KEY)); } catch (e) { console.error('[Referrals] Stripe fee check failed:', e.message); }
    }
    try { const r = release(); if (r.granted || r.payable) console.log('[Referrals] released', r); } catch (e) { console.error('[Referrals] release failed:', e.message); }
  };
  setTimeout(run, 60 * 1000).unref();
  sweepTimer = setInterval(run, 6 * 60 * 60 * 1000);
  sweepTimer.unref();
}

// ── What a referrer sees ─────────────────────────────────────────────────────
function summaryFor(userId) {
  const code = codeFor(userId);
  const visits = db.prepare('SELECT COALESCE(SUM(count), 0) AS n FROM referral_visits WHERE code = ?').get(code).n;
  const refs = db.prepare("SELECT * FROM referrals WHERE referrer_id = ? AND status != 'void' ORDER BY created_at DESC").all(userId);
  const people = refs.map((r) => {
    const friend = userById(r.referred_id);
    const paid = db.prepare('SELECT COUNT(*) AS n FROM referral_payments WHERE referral_id = ? AND ' + LIVE_PAYMENT).get(r.id).n;
    const rewards = db.prepare("SELECT type, jobs, amount_pence, status, hold_until FROM referral_rewards WHERE referral_id = ? AND status != 'void'").all(r.id);
    const jobs = rewards.filter((x) => x.type === 'jobs');
    let state = 'joined';
    if (jobs.some((x) => x.status === 'granted')) state = 'earned';
    else if (jobs.some((x) => x.status === 'held' || x.status === 'review')) state = 'on_the_way';
    else if (paid > 0) state = 'customer';
    return {
      name: shortName(friend),
      joined_at: r.created_at,
      reward_type: r.reward_type,
      paying: paid > 0,
      state,
      jobs: jobs.reduce((s, x) => s + (x.jobs || 0), 0),
      jobs_land_on: (jobs.find((x) => x.status === 'held') || {}).hold_until || null,
      commission_pence: rewards.filter((x) => x.type === 'cash').reduce((s, x) => s + (x.amount_pence || 0), 0),
    };
  });
  const jobsRows = db.prepare("SELECT status, COALESCE(SUM(jobs), 0) AS n FROM referral_rewards WHERE referrer_id = ? AND type = 'jobs' GROUP BY status").all(userId);
  const jobsBy = Object.fromEntries(jobsRows.map((r) => [r.status, r.n]));
  return {
    code,
    link: linkFor(code),
    visits,
    joined: refs.length,
    paying: people.filter((p) => p.paying).length,
    jobs_earned: jobsBy.granted || 0,
    jobs_on_the_way: (jobsBy.held || 0) + (jobsBy.review || 0),
    people,
    rewards: rewardTable(),
    hold_days: setting('ref_jobs_hold_days'),
    affiliate: affiliateSummary(userId),
    add_code: addCodeState(userId),
  };
}

// ── Affiliate workflow ───────────────────────────────────────────────────────
function balances(userId) {
  const rows = db.prepare("SELECT status, COALESCE(SUM(amount_pence), 0) AS n FROM referral_rewards WHERE referrer_id = ? AND type = 'cash' AND status != 'void' GROUP BY status").all(userId);
  const by = Object.fromEntries(rows.map((r) => [r.status, r.n]));
  return { held: (by.held || 0) + (by.review || 0), payable: by.payable || 0, paid: by.paid || 0 };
}

function affiliateSummary(userId) {
  const a = affiliateRow(userId);
  if (!a) return { status: 'none' };
  const out = { status: a.status, applied_at: a.applied_at, reviewed_at: a.reviewed_at, commission_pct: commissionPct(userId), months: setting('ref_cash_months') };
  if (a.status === 'approved' || a.status === 'suspended') {
    out.balances = balances(userId);
    out.stripe_connected = !!accountFor(a);
    out.stripe_ready = !!accountFor(a) && !!a.stripe_ready;
    out.connect_open = connectOpenFor(userId);
    out.connect_test = out.connect_open && connectMode() === 'test';
    out.min_payout_pence = setting('ref_min_payout_pence');
    out.hold_days = setting('ref_cash_hold_days');
    out.payouts = db.prepare('SELECT id, amount_pence, status, created_at FROM affiliate_payouts WHERE user_id = ? ORDER BY created_at DESC LIMIT 50').all(userId);
    out.recent = db.prepare("SELECT amount_pence, status, reason, hold_until, created_at FROM referral_rewards WHERE referrer_id = ? AND type = 'cash' AND status != 'void' ORDER BY created_at DESC LIMIT 50").all(userId);
  }
  return out;
}

function apply(userId, { website, audience, how_promote, terms }) {
  const user = userById(userId);
  if (!user) return { ok: false, error: 'Account not found.' };
  if (!terms) return { ok: false, error: 'Please accept the affiliate terms.' };
  const existing = affiliateRow(userId);
  if (existing && ['pending', 'approved'].includes(existing.status)) return { ok: true, status: existing.status, already: true };
  if (existing && existing.status === 'suspended') return { ok: false, error: 'Your affiliate account is suspended. Please contact us.' };
  const clip = (s, n) => String(s || '').trim().slice(0, n) || null;
  db.prepare(`INSERT INTO affiliates (user_id, status, applied_at, website, audience, how_promote, terms_accepted_at, terms_version)
    VALUES (?, 'pending', CURRENT_TIMESTAMP, ?, ?, ?, CURRENT_TIMESTAMP, ?)
    ON CONFLICT(user_id) DO UPDATE SET status = 'pending', applied_at = CURRENT_TIMESTAMP, reviewed_at = NULL, reviewed_by = NULL,
      website = excluded.website, audience = excluded.audience, how_promote = excluded.how_promote,
      terms_accepted_at = CURRENT_TIMESTAMP, terms_version = excluded.terms_version`)
    .run(userId, clip(website, 300), clip(audience, 1000), clip(how_promote, 2000), TERMS_VERSION);
  bell({ type: 'affiliate_application', title: 'Affiliate application: ' + (user.full_name || user.email), detail: [user.email, user.company, clip(website, 120)].filter(Boolean).join(' · '), icon: 'user-plus' });
  mail(adminEmail(), 'Affiliate application — ' + (user.full_name || user.email), 'New affiliate application', [
    (user.full_name || user.email) + ' (' + user.email + ') has applied to be an AI QS affiliate.',
    'Website / social: ' + (clip(website, 300) || 'not given'),
    'Audience: ' + (clip(audience, 1000) || 'not given'),
    'How they would promote us: ' + (clip(how_promote, 2000) || 'not given'),
  ], { ctaText: 'Review it', ctaUrl: portalUrl() + '/admin?tab=referrals' });
  mail(user.email, 'We have your affiliate application', 'Thanks for applying', [
    "Thanks for applying to the AI QS affiliate programme. We'll look at your application and email you within two working days.",
    'Once you are approved you will earn ' + setting('ref_cash_pct') + '% of the cash we collect from the builders you send us (after VAT and card or app store fees) for their first ' + setting('ref_cash_months') + ' months.',
  ]);
  return { ok: true, status: 'pending' };
}

function review(userId, decision, adminId, note) {
  const a = affiliateRow(userId);
  if (!a) return { ok: false, error: 'No application for that account.' };
  const to = { approve: 'approved', reject: 'rejected', suspend: 'suspended', reinstate: 'approved' }[decision];
  if (!to) return { ok: false, error: 'Unknown decision.' };
  db.prepare('UPDATE affiliates SET status = ?, reviewed_at = CURRENT_TIMESTAMP, reviewed_by = ?, notes = COALESCE(?, notes) WHERE user_id = ?')
    .run(to, adminId || null, note ? String(note).slice(0, 2000) : null, userId);
  const user = userById(userId);
  if (user && decision === 'approve') {
    codeFor(userId);
    logActivity(user, 'affiliate_approved', 'approved as an affiliate');
    mail(user.email, "You're an AI QS affiliate", "You're approved", [
      'Welcome to the AI QS affiliate programme. Your link is ready: ' + linkFor(codeFor(userId)),
      'Every builder who signs up through it gets their first BoQ free, and you earn ' + commissionPct(userId) + '% of the cash we collect from them (after VAT and card or app store fees) for their first ' + setting('ref_cash_months') + ' months.',
      'Connect a Stripe account from your dashboard so we can pay you.',
    ], { ctaText: 'Open your affiliate dashboard', ctaUrl: portalUrl() + '/affiliate' });
    push(userId, "You're an AI QS affiliate", 'Your link is ready. Connect Stripe to get paid.', '/affiliate');
  } else if (user && decision === 'reject') {
    mail(user.email, 'Your AI QS affiliate application', 'About your application', [
      "Thanks for applying to the AI QS affiliate programme. We're not able to approve it at the moment.",
      note ? String(note).slice(0, 1000) : 'You can still share your referral link: the builders you send get their first BoQ free, and you get free jobs when they buy.',
    ]);
  } else if (user && decision === 'suspend') {
    logActivity(user, 'affiliate_suspended', 'affiliate account suspended');
  }
  return { ok: true, status: to };
}

function setCommission(userId, pct) {
  if (!affiliateRow(userId)) return { ok: false, error: 'Not an affiliate.' };
  const v = pct === null || pct === '' ? null : Math.max(0, Math.min(50, Number(pct)));
  if (v !== null && !Number.isFinite(v)) return { ok: false, error: 'Commission must be a number.' };
  db.prepare('UPDATE affiliates SET commission_pct = ? WHERE user_id = ?').run(v, userId);
  return { ok: true, commission_pct: commissionPct(userId) };
}

// ── Stripe Connect (Express) for affiliates ─────────────────────────────────
// Connect uses STRIPE_CONNECT_SECRET_KEY when it is set, so it can be tried
// end to end on a test key while the portal takes real payments on
// STRIPE_SECRET_KEY. Otherwise it uses STRIPE_SECRET_KEY. A live key is
// refused unless REFERRAL_PAYOUTS_LIVE=1 is set on purpose.
// In test mode only the emails in REFERRAL_CONNECT_TESTERS (comma-separated,
// or * for everyone) can connect. Payouts are then £1 test transfers that
// never touch real commission.
const TEST_TRANSFER_PENCE = 100;
function connectKey() { return process.env.STRIPE_CONNECT_SECRET_KEY || process.env.STRIPE_SECRET_KEY || ''; }
function connectMode() { return /^(sk|rk)_live_/.test(connectKey()) ? 'live' : 'test'; }
function connectTesters() {
  return String(process.env.REFERRAL_CONNECT_TESTERS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
}
function stripeClient() {
  const key = connectKey();
  if (!key) return { error: 'Stripe is not configured on the server.', code: 'STRIPE_NOT_CONFIGURED' };
  if (connectMode() === 'live' && process.env.REFERRAL_PAYOUTS_LIVE !== '1') {
    return { error: 'Affiliate payouts are switched off on live Stripe keys. To try them, add a test key as STRIPE_CONNECT_SECRET_KEY. Set REFERRAL_PAYOUTS_LIVE=1 only once the programme is signed off.', code: 'LIVE_BLOCKED' };
  }
  return { stripe: require('stripe')(key), mode: connectMode() };
}
// Whether this affiliate may connect a payout account right now.
function connectOpenFor(userId) {
  if (stripeClient().error) return false;
  if (connectMode() === 'live') return true;
  const list = connectTesters();
  if (list.includes('*')) return true;
  const u = userById(userId);
  return !!(u && u.email && list.includes(String(u.email).toLowerCase()));
}
// The saved Connect account, but only if it was made in the current mode.
function accountFor(a) {
  if (!a || !a.stripe_account_id) return null;
  if (a.stripe_mode && a.stripe_mode !== connectMode()) return null;
  return a.stripe_account_id;
}
const NOT_OPEN = 'Connecting your bank opens soon. Your commission keeps building up here in the meantime.';

async function connectLink(userId, returnPath) {
  const a = affiliateRow(userId);
  if (!a || a.status !== 'approved') return { ok: false, error: 'Only approved affiliates can connect a payout account.' };
  const s = stripeClient();
  if (s.error) return { ok: false, error: NOT_OPEN, code: s.code };
  if (!connectOpenFor(userId)) return { ok: false, error: NOT_OPEN, code: 'NOT_OPEN' };
  let accountId = accountFor(a);
  if (!accountId) {
    const u = userById(userId);
    const account = await s.stripe.accounts.create({
      type: 'express',
      country: 'GB',
      email: (u && u.email) || undefined,
      capabilities: { transfers: { requested: true } },
      business_profile: { product_description: 'Refers builders to AI QS and is paid commission.' },
      metadata: { user_id: userId, purpose: 'aiqs_affiliate' },
    });
    accountId = account.id;
    db.prepare('UPDATE affiliates SET stripe_account_id = ?, stripe_mode = ?, stripe_ready = 0 WHERE user_id = ?').run(accountId, s.mode, userId);
  }
  const back = String(returnPath || '/affiliate');
  const path = back.startsWith('/') && !back.startsWith('//') ? back : '/affiliate';
  const sep = path.includes('?') ? '&' : '?';
  const link = await s.stripe.accountLinks.create({
    account: accountId,
    refresh_url: portalUrl() + path + sep + 'stripe=refresh',
    return_url: portalUrl() + path + sep + 'stripe=return',
    type: 'account_onboarding',
  });
  return { ok: true, url: link.url };
}

async function refreshConnect(userId) {
  const a = affiliateRow(userId);
  const accountId = accountFor(a);
  if (!accountId) return { connected: false, ready: false };
  const s = stripeClient();
  if (s.error) return { connected: true, ready: !!a.stripe_ready };
  try {
    const acct = await s.stripe.accounts.retrieve(accountId);
    const ready = !!(acct.details_submitted && (acct.payouts_enabled || (acct.capabilities && acct.capabilities.transfers === 'active')));
    db.prepare('UPDATE affiliates SET stripe_ready = ? WHERE user_id = ?').run(ready ? 1 : 0, userId);
    return { connected: true, ready };
  } catch (e) {
    return { connected: true, ready: !!a.stripe_ready };
  }
}

// Test mode only: send £1 of Stripe test money to an affiliate's connected
// account, to prove the payout path. Commission is not touched.
async function testTransfer(userId, adminId) {
  const a = affiliateRow(userId);
  if (!a) return { ok: false, error: 'Not an affiliate.' };
  const s = stripeClient();
  if (s.error) return { ok: false, error: s.error, code: s.code };
  if (s.mode !== 'test') return { ok: false, error: 'Test transfers are only for test mode.' };
  const accountId = accountFor(a);
  if (!accountId || !a.stripe_ready) return { ok: false, error: 'They have not finished connecting Stripe yet.' };
  const id = 'po_' + uuidv4().replace(/-/g, '').slice(0, 20);
  db.prepare("INSERT INTO affiliate_payouts (id, user_id, amount_pence, status, created_by, mode) VALUES (?, ?, ?, 'pending', ?, 'test')").run(id, userId, TEST_TRANSFER_PENCE, adminId || null);
  try {
    const transfer = await s.stripe.transfers.create({
      amount: TEST_TRANSFER_PENCE,
      currency: 'gbp',
      destination: accountId,
      description: 'AI QS affiliate test transfer',
      metadata: { payout_id: id, user_id: userId, test: 'yes' },
    }, { idempotencyKey: 'aiqs-affiliate-' + id });
    db.prepare("UPDATE affiliate_payouts SET status = 'test', stripe_transfer_id = ? WHERE id = ?").run(transfer.id, id);
    return { ok: true, payout_id: id, amount_pence: TEST_TRANSFER_PENCE, transfer_id: transfer.id };
  } catch (err) {
    db.prepare("UPDATE affiliate_payouts SET status = 'failed', error = ? WHERE id = ?").run(String(err.message || err).slice(0, 500), id);
    return { ok: false, error: 'Stripe refused the test transfer: ' + (err.message || err) };
  }
}

// Pay everything payable to one affiliate by Stripe transfer.
async function payout(userId, adminId) {
  const a = affiliateRow(userId);
  if (!a) return { ok: false, error: 'Not an affiliate.' };
  if (a.status !== 'approved') return { ok: false, error: 'This affiliate is ' + a.status + '.' };
  const s = stripeClient();
  if (s.error) return { ok: false, error: s.error, code: s.code };
  if (s.mode === 'test') return { ok: false, error: 'Stripe Connect is in test mode, so real commission cannot be paid. Use "Test £1" to try a payout with test money.', code: 'TEST_MODE' };
  const accountId = accountFor(a);
  if (!accountId || !a.stripe_ready) return { ok: false, error: 'They have not finished connecting Stripe yet.' };
  const rows = db.prepare("SELECT * FROM referral_rewards WHERE referrer_id = ? AND type = 'cash' AND status = 'payable' AND payout_id IS NULL").all(userId);
  const total = rows.reduce((sum, r) => sum + r.amount_pence, 0);
  const min = setting('ref_min_payout_pence');
  if (total < min) return { ok: false, error: 'Only £' + (Math.max(0, total) / 100).toFixed(2) + ' is payable; the minimum payout is £' + (min / 100).toFixed(2) + '.' };

  const id = 'po_' + uuidv4().replace(/-/g, '').slice(0, 20);
  db.transaction(() => {
    db.prepare("INSERT INTO affiliate_payouts (id, user_id, amount_pence, status, created_by, mode) VALUES (?, ?, ?, 'pending', ?, ?)").run(id, userId, total, adminId || null, s.mode);
    const mark = db.prepare("UPDATE referral_rewards SET payout_id = ? WHERE id = ? AND status = 'payable' AND payout_id IS NULL");
    for (const r of rows) mark.run(id, r.id);
  })();
  try {
    const transfer = await s.stripe.transfers.create({
      amount: total,
      currency: 'gbp',
      destination: accountId,
      description: 'AI QS affiliate commission',
      metadata: { payout_id: id, user_id: userId },
    }, { idempotencyKey: 'aiqs-affiliate-' + id });
    db.transaction(() => {
      db.prepare("UPDATE affiliate_payouts SET status = 'paid', stripe_transfer_id = ? WHERE id = ?").run(transfer.id, id);
      db.prepare("UPDATE referral_rewards SET status = 'paid', paid_at = CURRENT_TIMESTAMP WHERE payout_id = ?").run(id);
    })();
    const u = userById(userId);
    if (u) {
      const amt = '£' + (total / 100).toFixed(2);
      mail(u.email, 'AI QS affiliate payout: ' + amt, amt + ' is on its way', [
        'We have sent ' + amt + ' of affiliate commission to your Stripe account. Stripe pays it into your bank on its usual schedule.',
      ], { ctaText: 'Open your affiliate dashboard', ctaUrl: portalUrl() + '/affiliate' });
      push(userId, 'Affiliate payout: ' + amt, 'Sent to your Stripe account.', '/affiliate');
    }
    return { ok: true, payout_id: id, amount_pence: total, transfer_id: transfer.id };
  } catch (err) {
    db.transaction(() => {
      db.prepare("UPDATE affiliate_payouts SET status = 'failed', error = ? WHERE id = ?").run(String(err.message || err).slice(0, 500), id);
      db.prepare('UPDATE referral_rewards SET payout_id = NULL WHERE payout_id = ?').run(id);
    })();
    return { ok: false, error: 'Stripe refused the transfer: ' + (err.message || err) };
  }
}

// ── Stripe, app store and pending-credit adapters ──────────────────────────
// Each never throws: a referral problem must not break a payment.
function quietly(label, fn) {
  try {
    const out = fn();
    if (out && typeof out.then === 'function') return out.catch((e) => { console.error('[Referrals] ' + label + ' failed:', e.message); return null; });
    return out;
  } catch (e) {
    console.error('[Referrals] ' + label + ' failed:', e.message);
    return null;
  }
}
const isReferred = (userId) => !!(userId && db.prepare("SELECT 1 FROM referrals WHERE referred_id = ? AND status != 'void'").get(userId));

// A paid Stripe invoice for a MAX subscription. `plan` is { plan, interval }.
function recordStripeInvoice(invoice, userId, plan) {
  if (!invoice || !plan || !isReferred(userId)) return { recorded: false };
  const paidAt = invoice.status_transitions && invoice.status_transitions.paid_at ? new Date(invoice.status_transitions.paid_at * 1000).toISOString() : null;
  return recordPayment({
    userId, ref: 'stripe:inv:' + invoice.id, refundRef: invoice.payment_intent || invoice.charge || null,
    kind: 'subscription', plan: plan.plan, interval: plan.interval,
    amountPence: invoice.amount_paid, currency: invoice.currency, source: 'stripe', paidAt,
  });
}

// A subscription found at Stripe after the account was made (bought on the
// website first): count the invoices already paid.
async function recordStripeSubscriptionHistory(stripe, userId, subscription) {
  if (!stripe || !subscription || !isReferred(userId)) return 0;
  const plan = require('./maxPlans').planForSubscription(subscription);
  if (!plan) return 0;
  const list = await stripe.invoices.list({ subscription: subscription.id, status: 'paid', limit: 24 });
  let n = 0;
  for (const inv of (list.data || []).slice().reverse()) if (recordStripeInvoice(inv, userId, plan).recorded) n++;
  return n;
}

// A Stripe charge was refunded or disputed.
async function stripeRefund(charge, stripe, reason) {
  if (!charge) return null;
  const refunded = reason === 'disputed' ? charge.amount : (charge.amount_refunded != null ? charge.amount_refunded : charge.amount);
  const match = { ref: charge.invoice ? 'stripe:inv:' + charge.invoice : null, refundRef: charge.payment_intent || charge.id };
  let out = voidPayment(match, { refundedPence: refunded, reason: reason === 'disputed' ? 'payment disputed' : 'payment refunded' });
  // A pack paid before the account existed was recorded by its checkout
  // session alone: find the session for this payment.
  if (!out.payments && stripe && charge.payment_intent) {
    try {
      const sessions = await stripe.checkout.sessions.list({ payment_intent: charge.payment_intent, limit: 1 });
      const sess = sessions.data && sessions.data[0];
      if (sess) out = voidPayment({ ref: 'stripe:cs:' + sess.id }, { refundedPence: refunded, reason: reason === 'disputed' ? 'payment disputed' : 'payment refunded' });
    } catch (e) { /* nothing more to match on */ }
  }
  return out;
}

// Packs claimed at sign-up (pending_credits) and Stripe history, for an
// account that was linked after it had already paid through a pending row.
function recordClaimedPending(userId) {
  if (!isReferred(userId)) return 0;
  let n = 0;
  for (const row of db.prepare('SELECT * FROM pending_credits WHERE claimed_by = ? AND credits > 0').all(userId)) {
    const r = recordPayment({ userId, ref: 'stripe:cs:' + row.stripe_session_id, kind: 'pack', credits: row.credits, amountPence: row.amount_total, currency: 'gbp', source: 'stripe', paidAt: row.created_at });
    if (r.recorded) n++;
  }
  return n;
}

// ── Admin views ──────────────────────────────────────────────────────────────
function adminOverview() {
  const name = (id) => { const u = userById(id); return u ? { id: u.id, name: u.full_name || u.email, email: u.email, company: u.company || null } : { id, name: '(deleted)', email: null }; };
  const referrals = db.prepare('SELECT * FROM referrals ORDER BY created_at DESC LIMIT 300').all().map((r) => {
    const pays = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(amount_pence - COALESCE(refunded_pence, 0)), 0) AS total FROM referral_payments WHERE referral_id = ? AND ' + LIVE_PAYMENT).get(r.id);
    return { ...r, referrer: name(r.referrer_id), referred: name(r.referred_id), payments: pays.n, paid_pence: pays.total };
  });
  const queue = db.prepare("SELECT * FROM referral_rewards WHERE status = 'review' ORDER BY created_at").all()
    .map((r) => ({ ...r, referrer: name(r.referrer_id) }));
  const flagged = referrals.filter((r) => r.status === 'flagged');
  const affiliates = db.prepare('SELECT * FROM affiliates ORDER BY CASE status WHEN \'pending\' THEN 0 WHEN \'approved\' THEN 1 ELSE 2 END, applied_at DESC').all()
    .map((a) => ({ ...a, stripe_account_id: accountFor(a), stripe_ready: accountFor(a) ? a.stripe_ready : 0, user: name(a.user_id), code: db.prepare('SELECT code FROM referral_codes WHERE user_id = ?').get(a.user_id)?.code || null, balances: balances(a.user_id), effective_pct: commissionPct(a.user_id), referrals: db.prepare('SELECT COUNT(*) AS n FROM referrals WHERE referrer_id = ?').get(a.user_id).n }));
  const payouts = db.prepare('SELECT * FROM affiliate_payouts ORDER BY created_at DESC LIMIT 100').all().map((p) => ({ ...p, user: name(p.user_id) }));
  const totals = {
    referrals: db.prepare('SELECT COUNT(*) AS n FROM referrals').get().n,
    paying: db.prepare('SELECT COUNT(DISTINCT referral_id) AS n FROM referral_payments WHERE ' + LIVE_PAYMENT).get().n,
    jobs_granted: db.prepare("SELECT COALESCE(SUM(jobs), 0) AS n FROM referral_rewards WHERE type = 'jobs' AND status = 'granted'").get().n,
    jobs_held: db.prepare("SELECT COALESCE(SUM(jobs), 0) AS n FROM referral_rewards WHERE type = 'jobs' AND status = 'held'").get().n,
    cash_payable_pence: db.prepare("SELECT COALESCE(SUM(amount_pence), 0) AS n FROM referral_rewards WHERE type = 'cash' AND status = 'payable'").get().n,
    cash_paid_pence: db.prepare("SELECT COALESCE(SUM(amount_pence), 0) AS n FROM referral_rewards WHERE type = 'cash' AND status = 'paid'").get().n,
    visits: db.prepare('SELECT COALESCE(SUM(count), 0) AS n FROM referral_visits').get().n,
  };
  return { totals, referrals, queue, flagged, affiliates, payouts, settings: allSettings(), payouts_blocked: stripeClient().error || null,
    connect: { mode: connectMode(), separate_key: !!process.env.STRIPE_CONNECT_SECRET_KEY, testers: connectMode() === 'test' ? connectTesters() : [] } };
}

// Admin decision on a reward in review: release it (held, lands on the normal
// date — or now) or void it.
function decideReward(rewardId, decision, adminId) {
  const r = db.prepare('SELECT * FROM referral_rewards WHERE id = ?').get(rewardId);
  if (!r) return { ok: false, error: 'Reward not found.' };
  if (decision === 'approve') {
    if (r.status !== 'review') return { ok: false, error: 'That reward is not waiting for review.' };
    db.prepare("UPDATE referral_rewards SET status = 'held', review_reason = ? WHERE id = ?").run('approved by admin', r.id);
    release();
    return { ok: true, status: db.prepare('SELECT status FROM referral_rewards WHERE id = ?').get(r.id).status };
  }
  if (decision === 'void') {
    if (!['review', 'held', 'payable'].includes(r.status)) return { ok: false, error: 'Only a reward that has not landed or been paid can be voided.' };
    db.prepare("UPDATE referral_rewards SET status = 'void', void_reason = ? WHERE id = ?").run('voided by admin', r.id);
    return { ok: true, status: 'void' };
  }
  return { ok: false, error: 'Unknown decision.' };
}

// Admin decision on a flagged referral: clear it (its rewards in review go on
// hold as normal) or void it (and every reward it earned that has not landed).
function decideReferral(referralId, decision, adminId) {
  const r = db.prepare('SELECT * FROM referrals WHERE id = ?').get(referralId);
  if (!r) return { ok: false, error: 'Referral not found.' };
  if (decision === 'clear') {
    db.prepare("UPDATE referrals SET status = 'active', reviewed_at = CURRENT_TIMESTAMP, reviewed_by = ? WHERE id = ?").run(adminId || null, r.id);
    db.prepare("UPDATE referral_rewards SET status = 'held', review_reason = 'referral cleared by admin' WHERE referral_id = ? AND status = 'review'").run(r.id);
    release();
    return { ok: true, status: 'active' };
  }
  if (decision === 'void') {
    db.prepare("UPDATE referrals SET status = 'void', reviewed_at = CURRENT_TIMESTAMP, reviewed_by = ? WHERE id = ?").run(adminId || null, r.id);
    db.prepare("UPDATE referral_rewards SET status = 'void', void_reason = 'referral voided by admin' WHERE referral_id = ? AND status IN ('review','held','payable')").run(r.id);
    return { ok: true, status: 'void' };
  }
  return { ok: false, error: 'Unknown decision.' };
}

module.exports = {
  ensureSchema, SETTINGS, setting, allSettings, writeSetting, rewardTable, listPence,
  normaliseCode, canonicalEmail, codeFor, linkFor, lookup, recordVisit, ownerOfCode,
  attach, recordPayment, voidPayment, release, start, summaryFor,
  affiliateRow, isApprovedAffiliate, affiliateSummary, commissionPct, apply, review, setCommission,
  connectLink, refreshConnect, payout, balances, adminOverview, decideReward, decideReferral,
  firstName, shortName, TERMS_VERSION,
  quietly, isReferred, recordStripeInvoice, recordStripeSubscriptionHistory, stripeRefund, recordClaimedPending,
  cashCollected, stripeNetFor, settleStripePayment, settleStripeEstimates, earningsExamples, addCodeState,
  referralForJob,
  testTransfer, connectMode, connectOpenFor,
};
