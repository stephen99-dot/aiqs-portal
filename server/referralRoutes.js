// ═══════════════════════════════════════════════════════════════════════════════
// Referral and affiliate endpoints — server/referralRoutes.js
//
// publicRouter  (mounted at /api/public)
//   GET  /referrals/:code        who sent this link (first name only); counts a visit
//   GET  /affiliates/info        commission %, months, holding days, minimum payout
//   POST /affiliates/apply       apply without an account: makes one (no free
//                                BoQ), records the application, signs them in
//
// router        (mounted at /api/referrals, signed in)
//   GET  /me                     code, link, progress, the people they brought in
//   POST /claim                  add a code after sign-up (Google sign-in, the app)
//   POST /affiliate/apply        apply from an existing account
//   GET  /affiliate              affiliate status, balances, payouts
//   POST /affiliate/connect      Stripe Connect onboarding link
//
//   admin only:
//   GET  /admin                  everything for the Admin → Referrals tab
//   POST /admin/affiliates/:id   { decision: approve|reject|suspend|reinstate, note }
//   POST /admin/affiliates/:id/commission  { pct }   (blank = the default)
//   POST /admin/affiliates/:id/payout      pay what is payable (Stripe transfer)
//   POST /admin/affiliates/:id/test-transfer  test mode: £1 of test money
//   POST /admin/rewards/:id      { decision: approve|void }
//   POST /admin/referrals/:id    { decision: clear|void }
//   POST /admin/attach           { email, code }  link an account by hand
//   POST /admin/release          land held rewards whose time is up, now
//   PUT  /admin/settings         { key: value, … }
// ═══════════════════════════════════════════════════════════════════════════════

const express = require('express');
const db = require('./database');
const referrals = require('./referrals');
const { rateLimit } = require('./publicRateLimit');
const { generateToken, adminMiddleware } = require('./auth');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);

// ── Public ───────────────────────────────────────────────────────────────────
const publicRouter = express.Router();
const lookupLimiter = rateLimit({ windowMs: 60_000, max: 60 });
const applyLimiter = rateLimit({ windowMs: 60 * 60_000, max: 5 });

publicRouter.get('/referrals/:code', lookupLimiter, (req, res) => {
  const out = referrals.lookup(req.params.code);
  if (out.valid && req.query.visit !== '0') referrals.recordVisit(out.code);
  // What the free first BoQ is worth, for the landing page.
  res.json(out.valid ? { ...out, free_boq_pence: referrals.listPence({ kind: 'pack', credits: 1 }) } : out);
});

// The programme's terms in numbers, for the public page.
publicRouter.get('/affiliates/info', lookupLimiter, (req, res) => {
  res.json({
    commission_pct: referrals.setting('ref_cash_pct'),
    months: referrals.setting('ref_cash_months'),
    hold_days: referrals.setting('ref_cash_hold_days'),
    min_payout_pence: referrals.setting('ref_min_payout_pence'),
    terms_version: referrals.TERMS_VERSION,
    // What one builder earns you, product by product, and what they get free.
    examples: referrals.earningsExamples(),
    free_boq_pence: referrals.listPence({ kind: 'pack', credits: 1 }),
    attach_days: referrals.setting('ref_attach_days'),
  });
});

publicRouter.post('/affiliates/apply', applyLimiter, async (req, res) => {
  try {
    const b = req.body || {};
    // A bot that filled the hidden field gets a normal-looking answer.
    if (clip(b.website_url, 200)) return res.json({ ok: true, status: 'pending' });
    const email = clip(b.email, 254).toLowerCase();
    const fullName = clip(b.fullName, 200);
    const password = String(b.password || '');
    if (!fullName || !email) return res.status(400).json({ error: 'Please give your name and email address.' });
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Please enter a valid email address.' });
    if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
    if (!b.terms) return res.status(400).json({ error: 'Please accept the affiliate terms.' });
    if (db.prepare('SELECT 1 FROM users WHERE LOWER(email) = ?').get(email)) {
      return res.status(409).json({ error: 'There is already an account with that email. Sign in, then apply from the same page.', code: 'SIGN_IN' });
    }
    const user = await require('./routes').createClientAccount({
      email, fullName, company: clip(b.company, 200) || null, phone: clip(b.phone, 60) || null,
      via: 'from the affiliate application', password,
    });
    const out = referrals.apply(user.id, { website: b.website, audience: b.audience, how_promote: b.how_promote, terms: true });
    const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    res.status(201).json({
      ok: true, status: out.status,
      token: generateToken(fresh),
      user: { id: fresh.id, email: fresh.email, fullName: fresh.full_name, company: fresh.company, role: fresh.role },
    });
  } catch (err) {
    console.error('[Affiliates] public apply failed:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ── Signed in ────────────────────────────────────────────────────────────────
const router = express.Router();

router.get('/me', (req, res) => {
  try {
    res.json(referrals.summaryFor(req.user.id));
  } catch (err) {
    console.error('[Referrals] me failed:', err);
    res.status(500).json({ error: 'Could not load your referrals.' });
  }
});

const REASONS = {
  no_code: 'Please enter a referral code.',
  unknown_code: "We don't recognise that code.",
  self: "That's your own code.",
  already_referred: 'Your account already has a referral code on it.',
  circular: 'You referred that person, so they cannot refer you.',
  too_late: 'Referral codes can only be added in the first few weeks after signing up.',
  already_customer: 'Referral codes are for new customers.',
  no_user: 'Account not found.',
};
router.post('/claim', (req, res) => {
  const source = ['google', 'app'].includes(req.body && req.body.source) ? req.body.source : 'claim';
  const out = referrals.attach({ userId: req.user.id, code: req.body && req.body.code, source });
  if (!out.ok) return res.status(out.reason === 'unknown_code' || out.reason === 'no_code' ? 400 : 409).json({ ok: false, reason: out.reason, error: REASONS[out.reason] || 'That code could not be added.' });
  // A pack paid before the account, claimed at sign-in, counts too.
  referrals.quietly('claim backfill', () => referrals.recordClaimedPending(req.user.id));
  res.json({ ok: true, name: referrals.lookup(out.referral.code).name || null });
});

router.post('/affiliate/apply', (req, res) => {
  const b = req.body || {};
  const out = referrals.apply(req.user.id, { website: b.website, audience: b.audience, how_promote: b.how_promote, terms: !!b.terms });
  if (!out.ok) return res.status(400).json(out);
  res.json(out);
});

router.get('/affiliate', async (req, res) => {
  try {
    const a = referrals.affiliateRow(req.user.id);
    if (a && a.stripe_account_id && !a.stripe_ready) await referrals.refreshConnect(req.user.id);
    const code = referrals.codeFor(req.user.id);
    const summary = referrals.summaryFor(req.user.id);
    res.json({ ...referrals.affiliateSummary(req.user.id), code, link: referrals.linkFor(code), visits: summary.visits, joined: summary.joined, paying: summary.paying, people: summary.people });
  } catch (err) {
    console.error('[Affiliates] status failed:', err);
    res.status(500).json({ error: 'Could not load your affiliate account.' });
  }
});

router.post('/affiliate/connect', async (req, res) => {
  try {
    const out = await referrals.connectLink(req.user.id, (req.body && req.body.return_to) || '/affiliate');
    if (!out.ok) return res.status(out.code === 'STRIPE_NOT_CONFIGURED' ? 503 : 400).json(out);
    res.json(out);
  } catch (err) {
    console.error('[Affiliates] connect failed:', err);
    res.status(500).json({ error: 'Could not start Stripe onboarding: ' + (err.message || 'unknown error') });
  }
});

// ── Admin ────────────────────────────────────────────────────────────────────
const admin = express.Router();
admin.use(adminMiddleware);

admin.get('/', (req, res) => {
  try { res.json(referrals.adminOverview()); } catch (err) {
    console.error('[Referrals] admin overview failed:', err);
    res.status(500).json({ error: 'Could not load referrals.' });
  }
});

admin.post('/affiliates/:id', (req, res) => {
  const out = referrals.review(req.params.id, req.body && req.body.decision, req.user.id, req.body && req.body.note);
  res.status(out.ok ? 200 : 400).json(out);
});

admin.post('/affiliates/:id/commission', (req, res) => {
  const out = referrals.setCommission(req.params.id, req.body ? req.body.pct : null);
  res.status(out.ok ? 200 : 400).json(out);
});

admin.post('/affiliates/:id/payout', async (req, res) => {
  try {
    const out = await referrals.payout(req.params.id, req.user.id);
    res.status(out.ok ? 200 : 400).json(out);
  } catch (err) {
    console.error('[Affiliates] payout failed:', err);
    res.status(500).json({ error: 'Payout failed: ' + (err.message || 'unknown error') });
  }
});

// Test mode: £1 of Stripe test money to a connected affiliate.
admin.post('/affiliates/:id/test-transfer', async (req, res) => {
  try {
    const out = await referrals.testTransfer(req.params.id, req.user.id);
    res.status(out.ok ? 200 : 400).json(out);
  } catch (err) {
    console.error('[Affiliates] test transfer failed:', err);
    res.status(500).json({ error: 'Test transfer failed: ' + (err.message || 'unknown error') });
  }
});

admin.post('/rewards/:id', (req, res) => {
  const out = referrals.decideReward(req.params.id, req.body && req.body.decision, req.user.id);
  res.status(out.ok ? 200 : 400).json(out);
});

admin.post('/referrals/:id', (req, res) => {
  const out = referrals.decideReferral(req.params.id, req.body && req.body.decision, req.user.id);
  res.status(out.ok ? 200 : 400).json(out);
});

admin.post('/attach', (req, res) => {
  const email = clip(req.body && req.body.email, 254).toLowerCase();
  const u = email && db.prepare("SELECT id FROM users WHERE LOWER(email) = ? AND role != 'system'").get(email);
  if (!u) return res.status(404).json({ error: 'No account with that email.' });
  const out = referrals.attach({ userId: u.id, code: req.body && req.body.code, source: 'admin' });
  if (!out.ok) return res.status(400).json({ error: REASONS[out.reason] || out.reason });
  referrals.quietly('admin attach backfill', () => referrals.recordClaimedPending(u.id));
  res.json({ ok: true });
});

admin.post('/release', (req, res) => {
  res.json({ ok: true, ...referrals.release() });
});

admin.put('/settings', (req, res) => {
  try {
    const saved = {};
    for (const [k, v] of Object.entries(req.body || {})) {
      if (!referrals.SETTINGS[k]) continue;
      saved[k] = referrals.writeSetting(k, v, req.user.id);
    }
    res.json({ ok: true, saved, settings: referrals.allSettings() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.use('/admin', admin);

module.exports = { router, publicRouter };
