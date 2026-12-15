// ═══════════════════════════════════════════════════════════════════════════════
// MAX packages — server/billingRoutes.js   (mounted at /api/billing)
//
//   GET  /api/billing/max           the two plans, their prices and payment
//                                   links, the free-trial length, and what
//                                   this account has now
//   POST /api/billing/max/verify    just paid: find the subscription at Stripe
//                                   by the account's email and switch it on
//                                   (the webhook usually beats this; it is the
//                                   belt to that brace, as /office/verify is)
//   POST /api/billing/max/change    { plan, interval } switch an existing
//                                   subscription — MAX ⇄ MAX + Visualiser,
//                                   monthly ⇄ yearly — prorated by Stripe
//   POST /api/billing/max/cancel    stop at the end of the paid period
//   POST /api/billing/max/resume    undo that before the period ends
//   POST /api/billing/max/portal    a Stripe customer-portal link (card,
//                                   invoices) — needs the portal switched on
//                                   in the Stripe dashboard
//
// Buying is a Stripe Payment Link (one per plan and interval, from the
// environment — maxPlans.paymentLinks) stamped with the account by the client
// (utils/stripeLinks withUserRef), so checkout.session.completed carries the
// account id. Everything here runs as the signed-in account and only ever
// touches that account's own subscription.
//
// Two public routes (publicRouter, mounted at /api/public/max) serve the
// website, where the visitor is not signed in:
//
//   GET /api/public/max/start?plan=&interval=   straight to that plan's Stripe
//                                               Payment Link (the links live
//                                               in Render's environment, so
//                                               the website never holds them)
//   GET /api/public/max/checkout?session_id=    after checkout: which plan,
//                                               the email it was bought with
//                                               and whether that email has an
//                                               account yet — so the landing
//                                               page can say "log in" or
//                                               "create your account"
// ═══════════════════════════════════════════════════════════════════════════════

const express = require('express');
const db = require('./database');
const { authMiddleware } = require('./auth');
const plans = require('./maxPlans');
const { rateLimit } = require('./publicRateLimit');

function portalUrl() { return String(process.env.PORTAL_URL || 'https://aiqs-portal.onrender.com').replace(/\/+$/, ''); }

// ── Public: the website ──────────────────────────────────────────────────────
const publicRouter = express.Router();
publicRouter.use(rateLimit({ windowMs: 60_000, max: 30 }));

publicRouter.get('/start', (req, res) => {
  const plan = plans.PLANS[req.query.plan] ? String(req.query.plan) : 'max';
  const interval = plans.INTERVALS.includes(req.query.interval) ? String(req.query.interval) : 'month';
  const link = plans.paymentLinks()[plan][interval];
  // No link configured: the Plans page in the portal still sells the package.
  if (!link) return res.redirect(302, portalUrl() + '/register?next=' + encodeURIComponent('/upgrade?plan=' + plan + '&interval=' + interval));
  res.redirect(302, link);
});

// Checkout sessions are only looked up for a week: long enough to come back to
// the page, short enough that an old link stops saying anything.
const SESSION_MAX_AGE_S = 7 * 24 * 3600;
publicRouter.get('/checkout', async (req, res) => {
  const id = String(req.query.session_id || '');
  if (!/^cs_(test|live)_[A-Za-z0-9]{10,}$/.test(id)) return res.status(400).json({ error: 'That is not a checkout.' });
  const stripe = stripeClient();
  if (!stripe) return res.status(503).json({ error: 'Stripe not configured' });
  try {
    const session = await stripe.checkout.sessions.retrieve(id);
    if (!session || session.mode !== 'subscription' || !session.subscription) return res.status(404).json({ error: 'Checkout not found.' });
    if (session.created && Date.now() / 1000 - session.created > SESSION_MAX_AGE_S) return res.status(404).json({ error: 'Checkout not found.' });
    const subId = typeof session.subscription === 'string' ? session.subscription : session.subscription.id;
    const sub = await stripe.subscriptions.retrieve(subId);
    const match = plans.fromStripe(sub);
    if (!match) return res.status(404).json({ error: 'Not a MAX checkout.' });
    const email = String((session.customer_details && session.customer_details.email) || session.customer_email || '').trim().toLowerCase();
    const account = email ? db.prepare('SELECT id FROM users WHERE email = ?').get(email) : null;
    res.json({
      email,
      has_account: !!account,
      plan: match.plan,
      plan_name: plans.PLANS[match.plan].name,
      interval: match.interval,
      status: match.status,
      trial_ends_at: match.trial_ends_at || null,
    });
  } catch (err) {
    console.warn('[billing] checkout lookup failed:', err.message);
    res.status(404).json({ error: 'Checkout not found.' });
  }
});

// ── Signed in: the Plans page ────────────────────────────────────────────────
const router = express.Router();
router.use(authMiddleware);

function stripeClient() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  return require('stripe')(key);
}
function freshUser(id) { return db.prepare('SELECT * FROM users WHERE id = ?').get(id); }
function logEvent(user, eventType, text) {
  try {
    require('./activityRoutes').logActivity({ event_type: eventType, title: (user.full_name || user.email) + ' — ' + text, user_id: user.id, user_name: user.full_name, user_email: user.email });
  } catch (e) { /* audit only */ }
}

function current(user) {
  const e = plans.entitlements(user);
  let renders = null;
  try { renders = require('./maxRoutes')._internals.renderAllowance(user); } catch (err) { renders = null; }
  return { ...e, renders };
}

router.get('/max', (req, res) => {
  const user = freshUser(req.user.id) || req.user;
  res.json({
    plans: plans.catalogue(),
    links: plans.paymentLinks(),
    yearly_note: 'Two months free — twelve months for the price of ten.',
    trial_days: plans.trialDays(),
    current: current(user),
    stripe: { configured: !!process.env.STRIPE_SECRET_KEY, links: plans.linksConfigured() },
  });
});

// A live MAX subscription at Stripe under this account's email, switched on.
// A buyer may have more than one customer record there. Used just after a
// checkout (the webhook usually beats it), when an account is created by
// someone who paid first, and when the Plans page opens with no plan on the
// account. Returns the plan activated, or null.
async function attachByEmail(user) {
  if (!user || plans.isSubscribed(user)) return null;
  const stripe = stripeClient();
  if (!stripe) return null;
  const customers = await stripe.customers.list({ email: user.email, limit: 5 });
  for (const customer of customers.data) {
    const subs = await stripe.subscriptions.list({ customer: customer.id, status: 'all', limit: 20 });
    for (const sub of subs.data) {
      if (!plans.LIVE_STATUSES.includes(sub.status)) continue;
      const match = plans.fromStripe(sub);
      if (!match) continue;
      plans.activate(user, match);
      logEvent(user, 'max_plan_started', plans.PLANS[match.plan].name + ' started (found at Stripe under ' + user.email + ')');
      // Bought on the website before the account: payments already taken
      // count for the person who referred them.
      const referrals = require('./referrals');
      await referrals.quietly('MAX history', () => referrals.recordStripeSubscriptionHistory(stripe, user.id, sub));
      return match;
    }
  }
  return null;
}

// Just back from Stripe: look the subscription up and switch the plan on.
router.post('/max/verify', async (req, res) => {
  try {
    const user = freshUser(req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (plans.isSubscribed(user)) return res.json({ activated: true, current: current(user) });
    if (!stripeClient()) return res.status(500).json({ error: 'Stripe not configured' });
    const match = await attachByEmail(user);
    res.json({ activated: !!match, current: current(freshUser(user.id)) });
  } catch (err) {
    console.error('[billing] MAX verify failed:', err);
    res.status(500).json({ error: 'Could not check the subscription with Stripe.' });
  }
});

// The user's live Stripe subscription, or a reply explaining why not.
async function liveSubscription(req, res) {
  const user = freshUser(req.user.id);
  if (!user) { res.status(404).json({ error: 'User not found' }); return null; }
  if (!plans.isSubscribed(user) || !user.max_subscription_id) {
    res.status(400).json({ error: 'There is no MAX package on this account to change.', code: 'NO_SUBSCRIPTION' });
    return null;
  }
  // Bought in the iPhone app: Apple bills it, and only the App Store can
  // change or cancel it.
  if (plans.billedBy(user) === 'apple') {
    res.status(409).json({ error: 'Your MAX package is billed by Apple. Change or cancel it on your iPhone: Settings → your name → Subscriptions → AI QS.', code: 'APPLE_BILLED' });
    return null;
  }
  if (plans.billedBy(user) === 'google') {
    res.status(409).json({ error: 'Your MAX package is billed by Google Play. Change or cancel it in the Play Store app: your profile picture → Payments & subscriptions → Subscriptions → AI QS.', code: 'GOOGLE_BILLED' });
    return null;
  }
  const stripe = stripeClient();
  if (!stripe) { res.status(500).json({ error: 'Stripe not configured' }); return null; }
  const sub = await stripe.subscriptions.retrieve(user.max_subscription_id);
  if (!sub || !plans.LIVE_STATUSES.includes(sub.status)) {
    plans.syncFromStripe(user, sub || { id: user.max_subscription_id, status: 'canceled', items: { data: [] } });
    res.status(400).json({ error: 'That subscription is no longer live.', code: 'NO_SUBSCRIPTION' });
    return null;
  }
  return { user, stripe, sub };
}

// The Stripe price for a plan and interval: the configured ids, or the
// active GBP price with the plan's amount.
async function priceFor(stripe, plan, interval) {
  const prices = await stripe.prices.list({ active: true, type: 'recurring', limit: 100 });
  for (const p of prices.data) {
    const m = plans.planForPrice(p);
    if (m && m.plan === plan && m.interval === interval) return p;
  }
  return null;
}

router.post('/max/change', async (req, res) => {
  try {
    const plan = String((req.body && req.body.plan) || '').trim();
    const interval = String((req.body && req.body.interval) || '').trim();
    if (!plans.PLANS[plan]) return res.status(400).json({ error: 'Choose MAX or MAX + Visualiser.' });
    if (!plans.INTERVALS.includes(interval)) return res.status(400).json({ error: 'Choose monthly or yearly.' });
    const live = await liveSubscription(req, res);
    if (!live) return;
    const { user, stripe, sub } = live;
    const now = plans.fromStripe(sub);
    if (now && now.plan === plan && now.interval === interval) return res.json({ changed: false, current: current(user) });
    const price = await priceFor(stripe, plan, interval);
    if (!price) return res.status(503).json({ error: 'That price is not set up at Stripe yet. Contact us and we will switch you over.', code: 'PRICE_NOT_FOUND' });
    const item = sub.items.data[0];
    const updated = await stripe.subscriptions.update(sub.id, {
      items: [{ id: item.id, price: price.id }],
      proration_behavior: 'create_prorations',
      cancel_at_period_end: false,
    });
    plans.syncFromStripe(user, updated);
    logEvent(user, 'max_plan_changed', (now ? plans.PLANS[now.plan].short + ' ' + now.interval + 'ly → ' : '') + plans.PLANS[plan].short + ' ' + interval + 'ly');
    res.json({ changed: true, current: current(freshUser(user.id)) });
  } catch (err) {
    console.error('[billing] MAX change failed:', err);
    res.status(500).json({ error: 'Could not change the plan. Nothing has been altered — contact us and we will sort it.' });
  }
});

router.post('/max/cancel', async (req, res) => {
  try {
    const live = await liveSubscription(req, res);
    if (!live) return;
    const { user, stripe, sub } = live;
    const already = !!sub.cancel_at_period_end;
    const updated = already ? sub : await stripe.subscriptions.update(sub.id, { cancel_at_period_end: true });
    plans.syncFromStripe(user, updated);
    const ends = plans.fromStripe(updated);
    logEvent(user, 'max_plan_cancelled', 'MAX package cancelled — access ends ' + ((ends && ends.cancels_at) || '').slice(0, 10));
    // The webhook that follows sees the cancellation already recorded, so the
    // admin is told here.
    if (!already) require('./maxNotices').cancelled({ user: freshUser(user.id) || user, endsAt: ends && ends.cancels_at });
    res.json({ cancelled: true, current: current(freshUser(user.id)) });
  } catch (err) {
    console.error('[billing] MAX cancel failed:', err);
    res.status(500).json({ error: 'Could not cancel just now. Contact us and we will do it for you.' });
  }
});

router.post('/max/resume', async (req, res) => {
  try {
    const live = await liveSubscription(req, res);
    if (!live) return;
    const { user, stripe, sub } = live;
    const wasCancelling = !!sub.cancel_at_period_end;
    const updated = wasCancelling ? await stripe.subscriptions.update(sub.id, { cancel_at_period_end: false }) : sub;
    plans.syncFromStripe(user, updated);
    logEvent(user, 'max_plan_resumed', 'MAX package cancellation undone');
    if (wasCancelling) require('./maxNotices').resumed({ user: freshUser(user.id) || user });
    res.json({ resumed: true, current: current(freshUser(user.id)) });
  } catch (err) {
    console.error('[billing] MAX resume failed:', err);
    res.status(500).json({ error: 'Could not resume just now. Contact us and we will do it for you.' });
  }
});

router.post('/max/portal', async (req, res) => {
  try {
    const live = await liveSubscription(req, res);
    if (!live) return;
    const { stripe, sub } = live;
    const portalUrl = process.env.PORTAL_URL || 'https://aiqs-portal.onrender.com';
    const session = await stripe.billingPortal.sessions.create({ customer: typeof sub.customer === 'string' ? sub.customer : sub.customer.id, return_url: portalUrl + '/upgrade' });
    res.json({ url: session.url });
  } catch (err) {
    console.error('[billing] portal session failed:', err.message);
    res.status(503).json({ error: 'The billing page is not available just now. Contact us for invoices or to change your card.' });
  }
});

module.exports = router;
module.exports._internals = { priceFor, current };
module.exports.attachByEmail = attachByEmail;
module.exports.publicRouter = publicRouter;
