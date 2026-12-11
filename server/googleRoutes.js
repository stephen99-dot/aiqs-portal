// ═══════════════════════════════════════════════════════════════════════════════
// In-app purchases on Android — server/googleRoutes.js   (mounted at /api/google)
//
//   GET  /api/google/products       the product ids the app asks Google Play
//                                   for, this account's obfuscated account id,
//                                   what the account has now, and its Google
//                                   Play subscription (for a plan change)
//   POST /api/google/purchase       { productId, purchaseToken } — one Google
//                                   Play purchase, just bought or still
//                                   unacknowledged: checked with Google, then
//                                   the credits or the plan land on the account.
//                                   The app consumes / acknowledges it only
//                                   after this answers 200.
//   POST /api/google/restore        { purchases: [{ productId, purchaseToken }] }
//                                   — Restore purchases: the account's live MAX
//                                   subscription from Google Play
//   POST /api/google/notifications  Real-time developer notifications
//                                   (Google Cloud Pub/Sub push, no sign-in;
//                                   every one is re-checked with Google)
//
// See googlePlay.js for what each purchase does.
// ═══════════════════════════════════════════════════════════════════════════════

const express = require('express');
const crypto = require('crypto');
const { authMiddleware } = require('./auth');
const play = require('./googlePlay');
const apple = require('./appleIap');
const plans = require('./maxPlans');
const { accountState } = require('./storeAccount');
const db = require('./database');

const router = express.Router();

function refuse(res, err) {
  if (err instanceof play.GoogleError) return res.status(err.status).json({ error: err.message, code: err.code });
  console.error('[Google Play] failed:', err);
  return res.status(500).json({ error: 'The purchase could not be applied just now. It is safe with Google — open the app again and it will retry.', code: 'GOOGLE_RETRY' });
}

const same = (a, b) => {
  const x = Buffer.from(String(a || '')); const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// ── Google → us ──────────────────────────────────────────────────────────────
// Pub/Sub retries anything but a 2xx for up to a week, so a notification that
// could not be checked with Google just now answers 500 (try again); one that
// never will be (not ours, unreadable) answers 200 so it stops.
router.post('/notifications', express.json({ limit: '1mb' }), async (req, res) => {
  const want = String(process.env.GOOGLE_PLAY_RTDN_TOKEN || '').trim();
  if (want && !same(req.query.token, want)) return res.status(403).json({ error: 'wrong token' });
  try {
    const out = await play.handleNotification(req.body);
    console.log(`[Google Play] notification ${out.type || ''}: ${out.state}`);
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof play.GoogleError && err.status < 500) { console.warn('[Google Play] notification dropped:', err.message); return res.json({ ok: false, dropped: err.code }); }
    console.error('[Google Play] notification failed, Google will resend it:', err.message);
    res.status(500).json({ error: 'retry' });
  }
});

// ── The app ──────────────────────────────────────────────────────────────────
router.use(authMiddleware);

router.get('/products', (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id) || req.user;
  res.json({
    // GOOGLE_PLAY_ENABLED=0 on Render hides every Google Play buy button in
    // the app at once (the app falls back to the neutral notice).
    enabled: play.enabled(),
    ...play.catalogue(),
    // Google calls it the obfuscated account id; it is the same UUID the
    // App Store gets, so one account is recognised in both stores.
    app_account_token: apple.accountToken(req.user),
    trial_days: plans.trialDays(),
    plans: plans.catalogue().map((p) => ({ key: p.key, name: p.name, tagline: p.tagline, features: p.features, visualiser: p.visualiser })),
    current: { ...accountState(req.user.id), google: play.currentSubscription(user) },
  });
});

router.post('/purchase', async (req, res) => {
  const b = req.body || {};
  if (!b.purchaseToken || typeof b.purchaseToken !== 'string' || !b.productId || typeof b.productId !== 'string') {
    return res.status(400).json({ error: 'productId and purchaseToken are needed', code: 'GOOGLE_INVALID' });
  }
  try {
    const out = await play.processFromApp({ productId: b.productId, purchaseToken: b.purchaseToken }, req.user);
    res.json({ ...out, current: accountState(req.user.id) });
  } catch (err) { refuse(res, err); }
});

router.post('/restore', async (req, res) => {
  const list = Array.isArray(req.body && req.body.purchases)
    ? req.body.purchases.filter((p) => p && typeof p.purchaseToken === 'string' && typeof p.productId === 'string').slice(0, 20)
    : [];
  const results = [];
  for (const item of list) {
    const p = play.product(item.productId);
    // Restore brings back subscriptions. A pack is spent once; a pack still
    // unconsumed goes through /purchase.
    if (!p || p.kind !== 'subscription') { results.push({ product: item.productId, state: 'skipped' }); continue; }
    try { results.push(await play.processFromApp(item, req.user)); } catch (err) {
      results.push({ state: 'refused', error: err.message, code: err.code || 'GOOGLE_RETRY' });
    }
  }
  const current = accountState(req.user.id);
  const other = results.find((r) => r.code === 'GOOGLE_OTHER_ACCOUNT');
  const restored = !!(current.max.plan && current.max.billed_by === 'google');
  res.json({
    restored,
    results,
    message: restored ? `${current.max.plan_name} is on your account.` : other ? other.error : 'No Google Play subscription to restore for this Google account.',
    current,
  });
});

module.exports = router;
