// What an account has now, as the app's buy screens show it after a store
// purchase (Apple: appleRoutes.js, Google Play: googleRoutes.js).
const db = require('./database');
const plans = require('./maxPlans');

function accountState(userId) {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  let credits = null;
  try { const b = require('./boqCredits').getBoqBalance(userId); credits = b.total === Infinity ? null : b.total; } catch (e) { credits = null; }
  const e = plans.entitlements(user);
  return {
    credits, unlimited_credits: credits === null,
    max: { plan: e.plan, plan_name: e.plan_name, status: e.status, interval: e.interval, renews_at: e.renews_at, cancels_at: e.cancels_at, billed_by: e.billed_by, source: e.source },
  };
}

module.exports = { accountState };
