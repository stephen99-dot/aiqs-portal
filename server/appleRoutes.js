// ═══════════════════════════════════════════════════════════════════════════════
// In-app purchases on iPhone — server/appleRoutes.js   (mounted at /api/apple)
//
//   GET  /api/apple/products       the product ids the app asks StoreKit for,
//                                  this account's appAccountToken, and what
//                                  the account has now (credits, MAX plan)
//   POST /api/apple/purchase       { signedTransaction } — one StoreKit 2
//                                  transaction, just bought or left unfinished:
//                                  verified with Apple's signature, then the
//                                  credits or the plan land on the account.
//                                  The app finishes the transaction only after
//                                  this answers 200.
//   POST /api/apple/restore        { signedTransactions: [...] } — Restore
//                                  purchases: the account's live MAX
//                                  subscription from the App Store
//   POST /api/apple/notifications  App Store Server Notifications V2 (Apple,
//                                  no sign-in; the signature is the proof)
//
// See appleIap.js for what each transaction does.
// ═══════════════════════════════════════════════════════════════════════════════

const express = require('express');
const db = require('./database');
const { authMiddleware } = require('./auth');
const iap = require('./appleIap');
const plans = require('./maxPlans');

const router = express.Router();

function state(userId) {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  let credits = null;
  try { const b = require('./boqCredits').getBoqBalance(userId); credits = b.total === Infinity ? null : b.total; } catch (e) { credits = null; }
  const e = plans.entitlements(user);
  return {
    credits, unlimited_credits: credits === null,
    max: { plan: e.plan, plan_name: e.plan_name, status: e.status, interval: e.interval, renews_at: e.renews_at, cancels_at: e.cancels_at, billed_by: e.billed_by, source: e.source },
  };
}

function refuse(res, err) {
  if (err instanceof iap.AppleError) return res.status(err.status).json({ error: err.message, code: err.code });
  console.error('[Apple IAP] failed:', err);
  return res.status(500).json({ error: 'The purchase could not be applied just now. It is safe with Apple — open the app again and it will retry.', code: 'APPLE_RETRY' });
}

// ── Apple → us ───────────────────────────────────────────────────────────────
// Apple retries anything but a 200 for days, so a notification that verified
// but could not be applied answers 500 (try again); one that did not verify
// answers 400 (it never will).
router.post('/notifications', express.json({ limit: '1mb' }), (req, res) => {
  const signed = req.body && req.body.signedPayload;
  if (!signed) return res.status(400).json({ error: 'signedPayload missing' });
  try {
    const out = iap.handleNotification(signed);
    console.log(`[Apple IAP] notification ${out.type}${out.subtype ? '/' + out.subtype : ''}: ${out.state}`);
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof iap.AppleError) { console.warn('[Apple IAP] notification refused:', err.message); return res.status(400).json({ error: err.message }); }
    console.error('[Apple IAP] notification failed:', err);
    res.status(500).json({ error: 'retry' });
  }
});

// ── The app ──────────────────────────────────────────────────────────────────
router.use(authMiddleware);

router.get('/products', (req, res) => {
  res.json({
    // APPLE_IAP_ENABLED=0 on Render hides every App Store buy button in the
    // app at once (the app falls back to the neutral notice).
    enabled: String(process.env.APPLE_IAP_ENABLED || '1').trim() !== '0',
    ...iap.catalogue(),
    app_account_token: iap.accountToken(req.user),
    trial_days: plans.trialDays(),
    plans: plans.catalogue().map((p) => ({ key: p.key, name: p.name, tagline: p.tagline, features: p.features, visualiser: p.visualiser })),
    current: state(req.user.id),
  });
});

router.post('/purchase', (req, res) => {
  const signed = req.body && req.body.signedTransaction;
  if (!signed || typeof signed !== 'string') return res.status(400).json({ error: 'signedTransaction missing', code: 'APPLE_INVALID' });
  try {
    const out = iap.processFromApp(signed, req.user);
    res.json({ ...out, current: state(req.user.id) });
  } catch (err) { refuse(res, err); }
});

router.post('/restore', (req, res) => {
  const list = Array.isArray(req.body && req.body.signedTransactions) ? req.body.signedTransactions.filter((s) => typeof s === 'string').slice(0, 50) : [];
  const results = [];
  for (const signed of list) {
    try {
      const { product } = iap.verifyTransaction(signed);
      // Restore brings back subscriptions. A pack is spent once; a pack the
      // app still holds unfinished goes through /purchase.
      if (product.kind !== 'subscription') { results.push({ product: product.id, state: 'skipped' }); continue; }
      results.push(iap.processFromApp(signed, req.user));
    } catch (err) {
      results.push({ state: 'refused', error: err.message, code: err.code || 'APPLE_RETRY' });
    }
  }
  const current = state(req.user.id);
  const other = results.find((r) => r.code === 'APPLE_OTHER_ACCOUNT');
  res.json({
    restored: !!(current.max.plan && current.max.billed_by === 'apple'),
    results,
    message: current.max.plan && current.max.billed_by === 'apple'
      ? `${current.max.plan_name} is on your account.`
      : other ? other.error : 'No App Store subscription to restore for this Apple ID.',
    current,
  });
});

module.exports = router;
