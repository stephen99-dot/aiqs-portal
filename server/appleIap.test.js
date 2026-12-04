// In-app purchases on iPhone: an Apple transaction becomes BOQ credits or a
// MAX plan exactly once, App Store notifications keep the plan in step, and a
// refund takes back what it paid for. Signed with the test chain in
// fixtures/apple-test-chain, trusted here in place of Apple's root.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aiqs-apple-'));
process.env.AIQS_DATA_DIR = TMP;
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';
process.env.STRIPE_SECRET_KEY = 'sk_test_fake';
delete process.env.APPLE_BUNDLE_ID;
delete process.env.APPLE_PRODUCT_PREFIX;
delete process.env.APPLE_ALLOW_SANDBOX;

const { sign, ROOT_FINGERPRINT } = require('./fixtures/apple-test-chain/sign');
process.env.APPLE_ROOT_CA_SHA256 = ROOT_FINGERPRINT;

const db = require('./database');
require('./routes'); // its migrations add columns the sign-in check reads
const express = require('express');
const { generateToken } = require('./auth');
const plans = require('./maxPlans');

const app = express();
app.use(express.json());
app.use('/api/apple', require('./appleRoutes'));
app.use('/api/billing', require('./billingRoutes'));
const server = app.listen(0);
const BASE = 'http://127.0.0.1:' + server.address().port;
test.after(() => server.close());

const ANN = '0b6e9a52-6f0c-4c1e-9d55-6a1c2f6d8e11';
const BEN = '4c3f1d2a-8b7e-4f6a-a1b2-c3d4e5f6a7b8';
db.prepare("INSERT INTO users (id, email, password_hash, full_name, role, free_credits) VALUES (?, 'ann@t.t', 'x', 'Ann Archer', 'client', 0)").run(ANN);
db.prepare("INSERT INTO users (id, email, password_hash, full_name, role, free_credits) VALUES (?, 'ben@t.t', 'x', 'Ben Brick', 'client', 2)").run(BEN);
db.prepare("INSERT INTO users (id, email, password_hash, full_name, role, free_credits) VALUES ('legacy7', 'cat@t.t', 'x', 'Cat Cole', 'client', 0)").run();
const tokens = {
  ann: generateToken({ id: ANN, email: 'ann@t.t', role: 'client' }),
  ben: generateToken({ id: BEN, email: 'ben@t.t', role: 'client' }),
  cat: generateToken({ id: 'legacy7', email: 'cat@t.t', role: 'client' }),
};
const user = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);

async function call(method, url, body, who = 'ann') {
  const r = await fetch(BASE + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(who ? { Authorization: 'Bearer ' + tokens[who] } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json() };
}

const P = 'uk.co.theaiqs.portal';
const DAY = 86400e3;
let seq = 1000;
function tx(fields = {}) {
  const id = String(++seq);
  return {
    transactionId: id, originalTransactionId: id, bundleId: P, productId: P + '.boq5',
    purchaseDate: Date.now(), signedDate: Date.now(), type: 'Consumable', quantity: 1,
    environment: 'Production', price: 349990, currency: 'GBP', appAccountToken: ANN, ...fields,
  };
}
let nseq = 0;
function notification(type, subtype, t, renewal) {
  return sign({
    notificationType: type, ...(subtype ? { subtype } : {}), notificationUUID: 'n-' + (++nseq), version: '2.0', signedDate: Date.now(),
    data: { bundleId: P, environment: t.environment || 'Production', signedTransactionInfo: sign(t), ...(renewal ? { signedRenewalInfo: sign(renewal) } : {}) },
  });
}
const notify = (signedPayload) => call('POST', '/api/apple/notifications', { signedPayload }, null);

test('the app gets the product ids and this account\'s purchase token', async () => {
  const r = await call('GET', '/api/apple/products');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.packs.map((p) => p.id), [P + '.boq1', P + '.boq5', P + '.boq10', P + '.boq20']);
  assert.deepEqual(r.body.subscriptions.map((p) => p.id), [P + '.max.monthly', P + '.max.yearly', P + '.maxvis.monthly', P + '.maxvis.yearly']);
  assert.equal(r.body.app_account_token, ANN, 'a UUID account id is its own token');
  assert.equal(r.body.current.credits, 0);
  const cat = await call('GET', '/api/apple/products', null, 'cat');
  assert.match(cat.body.app_account_token, /^[0-9a-f-]{36}$/);
  assert.equal((await call('GET', '/api/apple/products', null, 'cat')).body.app_account_token, cat.body.app_account_token, 'and it stays the same');
});

test('a pack bought in the app adds its credits once, however often it is sent', async () => {
  const t = tx();
  const first = await call('POST', '/api/apple/purchase', { signedTransaction: sign(t) });
  assert.equal(first.status, 200);
  assert.equal(first.body.state, 'granted');
  assert.equal(first.body.credits, 5);
  assert.equal(first.body.current.credits, 5);
  const again = await call('POST', '/api/apple/purchase', { signedTransaction: sign(t) });
  assert.equal(again.body.state, 'already');
  assert.equal(user(ANN).free_credits, 5);
  assert.ok(db.prepare("SELECT 1 FROM usage_log WHERE action = 'doc_paid' AND detail = ?").get('Apple transaction ' + t.transactionId));
});

test('Apple\'s notification and the app racing each other still add the credits once', async () => {
  const t = tx({ productId: P + '.boq1' });
  assert.equal((await notify(notification('ONE_TIME_CHARGE', null, t))).status, 200);
  assert.equal(user(ANN).free_credits, 6);
  const fromApp = await call('POST', '/api/apple/purchase', { signedTransaction: sign(t) });
  assert.equal(fromApp.body.state, 'already');
  assert.equal(user(ANN).free_credits, 6);
});

test('the credits go to the account that bought them, named in the transaction', async () => {
  const t = tx({ productId: P + '.boq1', appAccountToken: BEN });
  const r = await call('POST', '/api/apple/purchase', { signedTransaction: sign(t) }, 'ann');
  assert.equal(r.body.state, 'granted');
  assert.equal(r.body.other_account, 'b•••@t.t');
  assert.equal(user(BEN).free_credits, 3);
  assert.equal(user(ANN).free_credits, 6);
});

test('forged, foreign and unknown purchases are refused', async () => {
  const [h, , s] = sign(tx()).split('.');
  const forged = h + '.' + Buffer.from(JSON.stringify(tx({ productId: P + '.boq20' }))).toString('base64url') + '.' + s;
  const a = await call('POST', '/api/apple/purchase', { signedTransaction: forged });
  assert.equal(a.status, 400); assert.equal(a.body.code, 'APPLE_UNVERIFIED');
  const b = await call('POST', '/api/apple/purchase', { signedTransaction: sign(tx({ bundleId: 'com.someone.else' })) });
  assert.equal(b.body.code, 'APPLE_WRONG_APP');
  const c = await call('POST', '/api/apple/purchase', { signedTransaction: sign(tx({ productId: P + '.boq999' })) });
  assert.equal(c.body.code, 'APPLE_UNKNOWN_PRODUCT');
  const d = await call('POST', '/api/apple/purchase', { signedTransaction: sign(tx()) }, null);
  assert.equal(d.status, 401);
  assert.equal(user(ANN).free_credits, 6, 'nothing was added');
});

test('sandbox purchases can be switched off', async () => {
  process.env.APPLE_ALLOW_SANDBOX = '0';
  try {
    const r = await call('POST', '/api/apple/purchase', { signedTransaction: sign(tx({ environment: 'Sandbox' })) });
    assert.equal(r.body.code, 'APPLE_SANDBOX_OFF');
  } finally { delete process.env.APPLE_ALLOW_SANDBOX; }
  const ok = await call('POST', '/api/apple/purchase', { signedTransaction: sign(tx({ environment: 'Sandbox', productId: P + '.boq1' })) });
  assert.equal(ok.body.state, 'granted', 'on by default, for App Review and TestFlight');
  assert.equal(user(ANN).free_credits, 7);
});

test('a refunded pack takes its credits back, never below zero, and a reversed refund returns them', async () => {
  const t = tx({ productId: P + '.boq10', appAccountToken: BEN });
  await call('POST', '/api/apple/purchase', { signedTransaction: sign(t) }, 'ben');
  assert.equal(user(BEN).free_credits, 13);
  db.prepare('UPDATE users SET free_credits = 4 WHERE id = ?').run(BEN); // spent nine on jobs
  await notify(notification('REFUND', null, { ...t, revocationDate: Date.now() }));
  assert.equal(user(BEN).free_credits, 0);
  await notify(notification('REFUND', null, { ...t, revocationDate: Date.now() }));
  assert.equal(user(BEN).free_credits, 0, 'once');
  await notify(notification('REFUND_REVERSED', null, t));
  assert.equal(user(BEN).free_credits, 10);
});

// ── MAX ──────────────────────────────────────────────────────────────────────
let maxTx;
test('subscribing in the app switches MAX on, billed by Apple', async () => {
  maxTx = tx({ productId: P + '.max.monthly', type: 'Auto-Renewable Subscription', expiresDate: Date.now() + 7 * DAY, offerType: 1, offerDiscountType: 'FREE_TRIAL', price: 0 });
  const r = await call('POST', '/api/apple/purchase', { signedTransaction: sign(maxTx) });
  assert.equal(r.status, 200);
  assert.equal(r.body.state, 'started');
  assert.equal(r.body.current.max.plan, 'max');
  assert.equal(r.body.current.max.status, 'trialing');
  assert.equal(r.body.current.max.billed_by, 'apple');
  const u = user(ANN);
  assert.equal(u.max_subscription_id, 'apple:' + maxTx.originalTransactionId);
  assert.equal(plans.entitlements(u).max, true);
  assert.equal(plans.entitlements(u).visualiser, false);
});

test('the website\'s Stripe buttons leave an Apple plan alone', async () => {
  const r = await call('POST', '/api/billing/max/cancel', {});
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'APPLE_BILLED');
  // A dead Stripe subscription found under the same email does not end it.
  const out = plans.syncFromStripe(user(ANN), { id: 'sub_old', status: 'canceled', items: { data: [{ price: { id: 'price_x', unit_amount: 5900, currency: 'gbp', recurring: { interval: 'month' } } }] } });
  assert.equal(out, null);
  assert.equal(user(ANN).max_plan, 'max');
});

test('renewal, cancelling and expiry from Apple keep the plan in step', async () => {
  const renewed = tx({ ...maxTx, transactionId: String(++seq), purchaseDate: Date.now() + 1000, expiresDate: Date.now() + 37 * DAY, offerType: undefined, offerDiscountType: undefined, price: 59990 });
  await notify(notification('DID_RENEW', null, renewed, { autoRenewStatus: 1, signedDate: Date.now() }));
  let u = user(ANN);
  assert.equal(u.max_plan_status, 'active');
  assert.equal(u.max_plan_renews_at.slice(0, 10), new Date(renewed.expiresDate).toISOString().slice(0, 10));
  assert.equal(u.max_plan_cancels_at, null);

  await notify(notification('DID_CHANGE_RENEWAL_STATUS', 'AUTO_RENEW_DISABLED', renewed, { autoRenewStatus: 0, signedDate: Date.now() }));
  u = user(ANN);
  assert.equal(u.max_plan, 'max', 'still on until the period ends');
  assert.ok(u.max_plan_cancels_at);

  // The app re-sending the older trial transaction does not wind it back.
  await call('POST', '/api/apple/purchase', { signedTransaction: sign(maxTx) });
  assert.equal(user(ANN).max_plan_status, 'active');

  await notify(notification('EXPIRED', 'VOLUNTARY', { ...renewed, expiresDate: Date.now() - 1000 }, { autoRenewStatus: 0, signedDate: Date.now() }));
  u = user(ANN);
  assert.equal(u.max_plan, null);
  assert.equal(plans.entitlements(u).max, false);
});

test('a card problem keeps MAX on through Apple\'s grace period, then ends it', async () => {
  const t = tx({ productId: P + '.maxvis.yearly', appAccountToken: BEN, type: 'Auto-Renewable Subscription', expiresDate: Date.now() + 365 * DAY, price: 789990 });
  assert.equal((await call('POST', '/api/apple/purchase', { signedTransaction: sign(t) }, 'ben')).body.state, 'started');
  assert.equal(plans.entitlements(user(BEN)).visualiser, true);
  const lapsed = { ...t, expiresDate: Date.now() - 1000 };
  await notify(notification('DID_FAIL_TO_RENEW', 'GRACE_PERIOD', lapsed, { autoRenewStatus: 1, gracePeriodExpiresDate: Date.now() + 6 * DAY, signedDate: Date.now() }));
  assert.equal(user(BEN).max_plan_status, 'past_due');
  assert.equal(plans.entitlements(user(BEN)).max, true);
  await notify(notification('GRACE_PERIOD_EXPIRED', null, lapsed, { autoRenewStatus: 1, signedDate: Date.now() }));
  assert.equal(user(BEN).max_plan, null);
  assert.equal(user(BEN).max_plan_status, 'unpaid');
});

test('an upgrade in the App Store switches the plan at once; a refund ends it', async () => {
  const first = tx({ productId: P + '.max.monthly', appAccountToken: BEN, type: 'Auto-Renewable Subscription', expiresDate: Date.now() + 30 * DAY });
  await call('POST', '/api/apple/purchase', { signedTransaction: sign(first) }, 'ben');
  assert.equal(user(BEN).max_plan, 'max');
  const up = { ...first, transactionId: String(++seq), productId: P + '.maxvis.monthly', purchaseDate: Date.now() + 1000 };
  await notify(notification('DID_CHANGE_RENEWAL_PREF', 'UPGRADE', up, { autoRenewStatus: 1, signedDate: Date.now() }));
  assert.equal(user(BEN).max_plan, 'max_visualiser');
  // The old, upgraded transaction arriving late changes nothing.
  await call('POST', '/api/apple/purchase', { signedTransaction: sign({ ...first, isUpgraded: true, revocationDate: Date.now() }) }, 'ben');
  assert.equal(user(BEN).max_plan, 'max_visualiser');
  await notify(notification('REFUND', null, { ...up, revocationDate: Date.now() }));
  assert.equal(user(BEN).max_plan, null);
});

test('one App Store subscription does not unlock a second account', async () => {
  const t = tx({ productId: P + '.max.yearly', type: 'Auto-Renewable Subscription', expiresDate: Date.now() + 300 * DAY });
  assert.equal((await call('POST', '/api/apple/purchase', { signedTransaction: sign(t) })).body.state, 'started');
  // Same Apple ID, signed in to the portal as Ben, taps Restore.
  const r = await call('POST', '/api/apple/restore', { signedTransactions: [sign(t), sign(tx({ productId: P + '.boq5' }))] }, 'ben');
  assert.equal(r.status, 200);
  assert.equal(r.body.restored, false);
  assert.match(r.body.message, /a•••@t\.t/);
  assert.equal(r.body.results[1].state, 'skipped', 'packs are not restored');
  assert.equal(user(BEN).max_plan, null);
  // Ann restoring her own gets it.
  const mine = await call('POST', '/api/apple/restore', { signedTransactions: [sign(t)] }, 'ann');
  assert.equal(mine.body.restored, true);
});

test('notifications: verified once, duplicates ignored, forgeries refused', async () => {
  const t = tx({ productId: P + '.boq1' });
  const n = notification('ONE_TIME_CHARGE', null, t);
  const before = user(ANN).free_credits;
  assert.equal((await notify(n)).status, 200);
  assert.equal((await notify(n)).status, 200);
  assert.equal(user(ANN).free_credits, before + 1);
  const test1 = sign({ notificationType: 'TEST', notificationUUID: 'n-test', data: { bundleId: P, environment: 'Sandbox' }, signedDate: Date.now() });
  assert.equal((await notify(test1)).status, 200);
  const [h, , s] = n.split('.');
  const forged = h + '.' + Buffer.from(JSON.stringify({ notificationType: 'REFUND', notificationUUID: 'zzz' })).toString('base64url') + '.' + s;
  assert.equal((await notify(forged)).status, 400);
  assert.equal((await notify(undefined)).status, 400);
  // A purchase that names no account we know is flagged, not lost.
  const stray = tx({ productId: P + '.boq1', appAccountToken: '99999999-9999-4999-8999-999999999999' });
  assert.equal((await notify(notification('ONE_TIME_CHARGE', null, stray))).status, 200);
  const row = db.prepare('SELECT outcome FROM apple_notifications WHERE transaction_id = ?').get(stray.transactionId);
  assert.equal(row.outcome, 'unmatched');
});
