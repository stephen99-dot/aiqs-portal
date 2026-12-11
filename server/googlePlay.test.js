// In-app purchases on Android: a Google Play purchase becomes BOQ credits or
// a MAX plan exactly once, is consumed or acknowledged at Google, Real-time
// developer notifications keep the plan in step, and a refund takes back what
// it paid for. Google's API is played here by a fake that keeps purchases in
// memory; nothing leaves the machine.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aiqs-google-'));
process.env.AIQS_DATA_DIR = TMP;
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';
process.env.STRIPE_SECRET_KEY = 'sk_test_fake';
for (const k of ['GOOGLE_PLAY_PACKAGE', 'GOOGLE_PLAY_PRODUCT_PREFIX', 'GOOGLE_PLAY_ENABLED', 'GOOGLE_PLAY_ALLOW_TEST', 'GOOGLE_PLAY_RTDN_TOKEN', 'FCM_SERVICE_ACCOUNT']) delete process.env[k];
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
process.env.GOOGLE_PLAY_SERVICE_ACCOUNT = JSON.stringify({
  type: 'service_account', client_email: 'play@aiqs-test.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
});

const db = require('./database');
require('./routes'); // its migrations add columns the sign-in check reads
const express = require('express');
const { generateToken } = require('./auth');
const plans = require('./maxPlans');
const play = require('./googlePlay');

const app = express();
app.use(express.json());
app.use('/api/google', require('./googleRoutes'));
app.use('/api/billing', require('./billingRoutes'));
const server = app.listen(0);
const BASE = 'http://127.0.0.1:' + server.address().port;
test.after(() => server.close());

const ANN = '7d1e2f3a-4b5c-4d6e-8f70-819203a4b5c6';
const BEN = '2a3b4c5d-6e7f-4081-9a2b-3c4d5e6f7a8b';
db.prepare("INSERT INTO users (id, email, password_hash, full_name, role, free_credits) VALUES (?, 'ann@g.t', 'x', 'Ann Archer', 'client', 0)").run(ANN);
db.prepare("INSERT INTO users (id, email, password_hash, full_name, role, free_credits) VALUES (?, 'ben@g.t', 'x', 'Ben Brick', 'client', 2)").run(BEN);
const tokens = {
  ann: generateToken({ id: ANN, email: 'ann@g.t', role: 'client' }),
  ben: generateToken({ id: BEN, email: 'ben@g.t', role: 'client' }),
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

// ── A pretend Google Play ────────────────────────────────────────────────────
const P = 'uk.co.theaiqs.portal';
const DAY = 86400e3;
const G = { packs: {}, subs: {}, consumed: [], acknowledged: [], signIns: 0, down: false };
const realFetch = global.fetch;
play._setFetch(async (url, opts = {}) => {
  url = String(url);
  if (G.down) throw new Error('ECONNRESET');
  const json = (status, body) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
  if (url === 'https://oauth2.googleapis.com/token') {
    G.signIns += 1;
    assert.match(String(opts.body), /assertion=/);
    return json(200, { access_token: 'ya29.test', expires_in: 3600 });
  }
  assert.equal(opts.headers.authorization, 'Bearer ya29.test');
  const m = /^https:\/\/androidpublisher\.googleapis\.com\/androidpublisher\/v3\/applications\/([^/]+)\/purchases\/(.+)$/.exec(url);
  if (!m || decodeURIComponent(m[1]) !== P) return json(404, { error: { message: 'Not found' } });
  const rest = m[2];
  let k;
  if ((k = /^products\/([^/]+)\/tokens\/([^/:]+):consume$/.exec(rest))) {
    const t = decodeURIComponent(k[2]); if (!G.packs[t]) return json(404, {});
    G.packs[t].consumptionState = 1; G.packs[t].acknowledgementState = 1; G.consumed.push(t); return json(200, {});
  }
  if ((k = /^products\/([^/]+)\/tokens\/([^/:]+)$/.exec(rest))) {
    const t = decodeURIComponent(k[2]); const p = G.packs[t];
    if (!p || p.productId !== decodeURIComponent(k[1])) return json(400, { error: { message: 'Invalid purchase token' } });
    return json(200, p);
  }
  if ((k = /^subscriptionsv2\/tokens\/([^/:]+)$/.exec(rest))) {
    const s = G.subs[decodeURIComponent(k[1])];
    return s ? json(200, s) : json(400, { error: { message: 'Invalid purchase token' } });
  }
  if ((k = /^subscriptions\/([^/]+)\/tokens\/([^/:]+):acknowledge$/.exec(rest))) {
    const s = G.subs[decodeURIComponent(k[2])]; if (!s) return json(404, {});
    s.acknowledgementState = 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED'; G.acknowledged.push(decodeURIComponent(k[2])); return json(200, {});
  }
  return json(404, {});
});
test.after(() => { global.fetch = realFetch; });

let seq = 0;
function pack(n, fields = {}) {
  const token = 'pt' + (++seq) + '.' + crypto.randomBytes(24).toString('base64url');
  G.packs[token] = { productId: P + '.boq' + n, purchaseState: 0, consumptionState: 0, acknowledgementState: 0, orderId: 'GPA.0000-' + seq, purchaseTimeMillis: String(Date.now()), obfuscatedExternalAccountId: ANN, quantity: 1, ...fields };
  return token;
}
function sub(suffix, fields = {}, item = {}) {
  const token = 'st' + (++seq) + '.' + crypto.randomBytes(24).toString('base64url');
  G.subs[token] = {
    subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE', latestOrderId: 'GPA.1111-' + seq, acknowledgementState: 'ACKNOWLEDGEMENT_STATE_PENDING',
    externalAccountIdentifiers: { obfuscatedExternalAccountId: ANN },
    lineItems: [{ productId: P + '.' + suffix, expiryTime: new Date(Date.now() + 30 * DAY).toISOString(), autoRenewingPlan: { autoRenewEnabled: true, recurringPrice: { currencyCode: 'GBP', units: '59', nanos: 990000000 } }, offerDetails: { basePlanId: suffix.endsWith('yearly') ? 'yearly' : 'monthly' }, ...item }],
    ...fields,
  };
  return token;
}
let mseq = 0;
function rtdn(payload, id) {
  const data = Buffer.from(JSON.stringify({ version: '1.0', packageName: P, eventTimeMillis: String(Date.now()), ...payload })).toString('base64');
  return call('POST', '/api/google/notifications', { message: { data, messageId: id || 'm' + (++mseq) }, subscription: 'projects/x/subscriptions/y' }, null);
}

// ── The catalogue ────────────────────────────────────────────────────────────
test('the app gets the product ids, base plans and this account\'s id for Google', async () => {
  const r = await call('GET', '/api/google/products');
  assert.equal(r.status, 200);
  assert.equal(r.body.enabled, true);
  assert.deepEqual(r.body.packs.map((p) => p.id), [P + '.boq1', P + '.boq5', P + '.boq10', P + '.boq20']);
  assert.deepEqual(r.body.subscriptions.map((p) => p.id + '/' + p.base_plan), [P + '.max.monthly/monthly', P + '.max.yearly/yearly', P + '.maxvis.monthly/monthly', P + '.maxvis.yearly/yearly']);
  assert.equal(r.body.app_account_token, ANN);
  assert.equal(r.body.current.google, null);
});

// ── Packs ────────────────────────────────────────────────────────────────────
test('a pack bought in the app adds its credits once and is consumed at Google', async () => {
  const t = pack(5);
  const r = await call('POST', '/api/google/purchase', { productId: P + '.boq5', purchaseToken: t });
  assert.equal(r.status, 200);
  assert.equal(r.body.state, 'granted');
  assert.equal(r.body.credits, 5);
  assert.equal(user(ANN).free_credits, 5);
  assert.ok(G.consumed.includes(t), 'consumed so it can be bought again');
  const again = await call('POST', '/api/google/purchase', { productId: P + '.boq5', purchaseToken: t });
  assert.equal(again.body.state, 'already');
  assert.equal(user(ANN).free_credits, 5);
});

test('the credits go to the account named in the purchase, not whoever is signed in', async () => {
  const t = pack(1, { obfuscatedExternalAccountId: BEN });
  const r = await call('POST', '/api/google/purchase', { productId: P + '.boq1', purchaseToken: t }, 'ann');
  assert.equal(r.body.state, 'granted');
  assert.equal(r.body.other_account, 'b•••@g.t');
  assert.equal(user(BEN).free_credits, 3);
  assert.equal(user(ANN).free_credits, 5);
});

test('made-up, mismatched, cancelled and pending purchases add nothing', async () => {
  let r = await call('POST', '/api/google/purchase', { productId: P + '.boq5', purchaseToken: 'not-a-real-token' });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'GOOGLE_UNVERIFIED');
  // A 1-credit token claimed as the 20 pack: Google answers for boq20 only.
  r = await call('POST', '/api/google/purchase', { productId: P + '.boq20', purchaseToken: pack(1) });
  assert.equal(r.body.code, 'GOOGLE_UNVERIFIED');
  r = await call('POST', '/api/google/purchase', { productId: P + '.boq500', purchaseToken: pack(1) });
  assert.equal(r.body.code, 'GOOGLE_UNKNOWN_PRODUCT');
  r = await call('POST', '/api/google/purchase', { productId: P + '.boq5', purchaseToken: pack(5, { purchaseState: 1 }) });
  assert.equal(r.body.code, 'GOOGLE_CANCELLED');
  const pending = pack(10, { purchaseState: 2 });
  r = await call('POST', '/api/google/purchase', { productId: P + '.boq10', purchaseToken: pending });
  assert.equal(r.status, 200);
  assert.equal(r.body.state, 'pending');
  assert.ok(!G.consumed.includes(pending));
  assert.equal(user(ANN).free_credits, 5);

  // The payment clears later: Google says so, and the credits land.
  G.packs[pending].purchaseState = 0;
  const n = await rtdn({ oneTimeProductNotification: { version: '1.0', notificationType: 1, purchaseToken: pending, sku: P + '.boq10' } });
  assert.equal(n.status, 200);
  assert.equal(user(ANN).free_credits, 15);
  assert.ok(G.consumed.includes(pending));
});

test('licence-tester purchases work, and can be switched off', async () => {
  let r = await call('POST', '/api/google/purchase', { productId: P + '.boq1', purchaseToken: pack(1, { purchaseType: 0 }) });
  assert.equal(r.body.state, 'granted');
  assert.equal(user(ANN).free_credits, 16);
  process.env.GOOGLE_PLAY_ALLOW_TEST = '0';
  try {
    r = await call('POST', '/api/google/purchase', { productId: P + '.boq1', purchaseToken: pack(1, { purchaseType: 0 }) });
    assert.equal(r.body.code, 'GOOGLE_TEST_OFF');
  } finally { delete process.env.GOOGLE_PLAY_ALLOW_TEST; }
  assert.equal(user(ANN).free_credits, 16);
});

test('a refunded pack takes its credits back, never below zero', async () => {
  const t = pack(5);
  await call('POST', '/api/google/purchase', { productId: P + '.boq5', purchaseToken: t });
  assert.equal(user(ANN).free_credits, 21);
  db.prepare('UPDATE users SET free_credits = 2 WHERE id = ?').run(ANN); // three used on jobs
  const r = await rtdn({ voidedPurchaseNotification: { purchaseToken: t, orderId: 'x', productType: 2, refundType: 1 } });
  assert.equal(r.status, 200);
  assert.equal(user(ANN).free_credits, 0);
  await rtdn({ voidedPurchaseNotification: { purchaseToken: t, orderId: 'x', productType: 2, refundType: 1 } });
  assert.equal(user(ANN).free_credits, 0);
  db.prepare('UPDATE users SET free_credits = 16 WHERE id = ?').run(ANN);
});

// ── Subscriptions ────────────────────────────────────────────────────────────
let maxToken;
test('subscribing in the app switches MAX on, billed by Google Play, and acknowledges it', async () => {
  maxToken = sub('max.monthly', {}, { offerPhase: { freeTrial: {} }, offerDetails: { basePlanId: 'monthly', offerId: 'free-trial' } });
  const r = await call('POST', '/api/google/purchase', { productId: P + '.max.monthly', purchaseToken: maxToken });
  assert.equal(r.status, 200);
  assert.equal(r.body.state, 'started');
  const u = user(ANN);
  assert.equal(u.max_plan, 'max');
  assert.equal(u.max_plan_status, 'trialing');
  assert.equal(u.max_subscription_id, 'google:' + maxToken);
  assert.equal(plans.billedBy(u), 'google');
  assert.ok(G.acknowledged.includes(maxToken));
  const p = await call('GET', '/api/google/products');
  assert.equal(p.body.current.max.billed_by, 'google');
  assert.deepEqual(p.body.current.google, { purchase_token: maxToken, product_id: P + '.max.monthly' });
});

test('the website\'s Stripe buttons leave a Google Play plan alone', async () => {
  const r = await call('POST', '/api/billing/max/cancel', {});
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'GOOGLE_BILLED');
  const out = plans.syncFromStripe(user(ANN), { id: 'sub_old', status: 'canceled', items: { data: [{ price: { id: 'price_x', unit_amount: 5900, currency: 'gbp', recurring: { interval: 'month' } } }] } });
  assert.equal(out, null);
  assert.equal(user(ANN).max_plan, 'max');
});

test('renewal, cancelling and a card problem from Google keep the plan in step', async () => {
  const s = G.subs[maxToken];
  s.lineItems[0].offerPhase = { basePrice: {} };
  s.lineItems[0].offerDetails = { basePlanId: 'monthly' };
  s.lineItems[0].expiryTime = new Date(Date.now() + 31 * DAY).toISOString();
  await rtdn({ subscriptionNotification: { version: '1.0', notificationType: 2, purchaseToken: maxToken, subscriptionId: P + '.max.monthly' } });
  let u = user(ANN);
  assert.equal(u.max_plan_status, 'active');
  assert.equal(u.max_plan_cancels_at, null);

  // Turned off renewal in the Play Store: stays on until the period ends.
  s.subscriptionState = 'SUBSCRIPTION_STATE_CANCELED';
  s.lineItems[0].autoRenewingPlan.autoRenewEnabled = false;
  await rtdn({ subscriptionNotification: { version: '1.0', notificationType: 3, purchaseToken: maxToken, subscriptionId: P + '.max.monthly' } });
  u = user(ANN);
  assert.equal(u.max_plan, 'max');
  assert.equal(u.max_plan_cancels_at.slice(0, 10), s.lineItems[0].expiryTime.slice(0, 10));

  // Back on.
  s.subscriptionState = 'SUBSCRIPTION_STATE_ACTIVE';
  s.lineItems[0].autoRenewingPlan.autoRenewEnabled = true;
  await rtdn({ subscriptionNotification: { version: '1.0', notificationType: 7, purchaseToken: maxToken, subscriptionId: P + '.max.monthly' } });
  assert.equal(user(ANN).max_plan_cancels_at, null);

  // The card fails: on through Google's grace period, a reminder is opened.
  s.subscriptionState = 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD';
  await rtdn({ subscriptionNotification: { version: '1.0', notificationType: 6, purchaseToken: maxToken, subscriptionId: P + '.max.monthly' } });
  u = user(ANN);
  assert.equal(u.max_plan, 'max');
  assert.equal(u.max_plan_status, 'past_due');
  const issue = db.prepare("SELECT * FROM max_payment_issues WHERE user_id = ? AND provider = 'google' AND resolved_at IS NULL").get(ANN);
  assert.ok(issue, 'payment issue opened');

  // Recovered.
  s.subscriptionState = 'SUBSCRIPTION_STATE_ACTIVE';
  await rtdn({ subscriptionNotification: { version: '1.0', notificationType: 1, purchaseToken: maxToken, subscriptionId: P + '.max.monthly' } });
  assert.equal(user(ANN).max_plan_status, 'active');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM max_payment_issues WHERE user_id = ? AND resolved_at IS NULL").get(ANN).n, 0);
});

test('a plan change replaces the old subscription; the old one ending changes nothing', async () => {
  const vis = sub('maxvis.monthly', { linkedPurchaseToken: maxToken });
  const r = await call('POST', '/api/google/purchase', { productId: P + '.maxvis.monthly', purchaseToken: vis });
  assert.equal(r.body.state, 'renewed');
  let u = user(ANN);
  assert.equal(u.max_plan, 'max_visualiser');
  assert.equal(u.max_subscription_id, 'google:' + vis);
  // Google ends the replaced one.
  G.subs[maxToken].subscriptionState = 'SUBSCRIPTION_STATE_EXPIRED';
  G.subs[maxToken].lineItems[0].expiryTime = new Date(Date.now() - 1000).toISOString();
  await rtdn({ subscriptionNotification: { version: '1.0', notificationType: 13, purchaseToken: maxToken, subscriptionId: P + '.max.monthly' } });
  u = user(ANN);
  assert.equal(u.max_plan, 'max_visualiser');
  assert.equal(u.max_subscription_id, 'google:' + vis);
  maxToken = vis;
});

test('one Google Play subscription does not unlock a second account', async () => {
  const r = await call('POST', '/api/google/purchase', { productId: P + '.maxvis.monthly', purchaseToken: maxToken }, 'ben');
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'GOOGLE_OTHER_ACCOUNT');
  assert.equal(user(BEN).max_plan, null);
  const restore = await call('POST', '/api/google/restore', { purchases: [{ productId: P + '.maxvis.monthly', purchaseToken: maxToken }] }, 'ben');
  assert.equal(restore.body.restored, false);
  assert.match(restore.body.message, /a•••@g\.t/);
});

test('restore brings back the plan on the account that bought it', async () => {
  const r = await call('POST', '/api/google/restore', { purchases: [{ productId: P + '.maxvis.monthly', purchaseToken: maxToken }, { productId: P + '.boq5', purchaseToken: pack(5) }] });
  assert.equal(r.body.restored, true);
  assert.equal(r.body.results[1].state, 'skipped');
});

test('a refund ends the plan; expiry of an ended plan says nothing more', async () => {
  const r = await rtdn({ voidedPurchaseNotification: { purchaseToken: maxToken, orderId: 'x', productType: 1, refundType: 1 } });
  assert.equal(r.status, 200);
  const u = user(ANN);
  assert.equal(u.max_plan, null);
  assert.equal(u.max_plan_status, 'canceled');
});

test('on hold (payment never recovered) switches MAX off', async () => {
  const t = sub('max.yearly', { externalAccountIdentifiers: { obfuscatedExternalAccountId: BEN } });
  await call('POST', '/api/google/purchase', { productId: P + '.max.yearly', purchaseToken: t }, 'ben');
  assert.equal(user(BEN).max_plan, 'max');
  assert.equal(user(BEN).max_plan_interval, 'year');
  G.subs[t].subscriptionState = 'SUBSCRIPTION_STATE_ON_HOLD';
  await rtdn({ subscriptionNotification: { version: '1.0', notificationType: 5, purchaseToken: t, subscriptionId: P + '.max.yearly' } });
  assert.equal(user(BEN).max_plan, null);
  assert.equal(user(BEN).max_plan_status, 'unpaid');
});

// ── Notifications ────────────────────────────────────────────────────────────
test('notifications: once each, other apps dropped, Google down means try again', async () => {
  const t = pack(1, { purchaseState: 2 });
  G.packs[t].purchaseState = 0;
  const id = 'dup-1';
  const before = user(ANN).free_credits;
  await rtdn({ oneTimeProductNotification: { notificationType: 1, purchaseToken: t, sku: P + '.boq1' } }, id);
  await rtdn({ oneTimeProductNotification: { notificationType: 1, purchaseToken: t, sku: P + '.boq1' } }, id);
  assert.equal(user(ANN).free_credits, before + 1);

  let r = await call('POST', '/api/google/notifications', { message: { data: Buffer.from(JSON.stringify({ packageName: 'com.other.app', testNotification: { version: '1.0' } })).toString('base64'), messageId: 'o1' } }, null);
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, false);

  r = await rtdn({ testNotification: { version: '1.0' } });
  assert.equal(r.status, 200);

  G.down = true;
  try {
    const t2 = pack(5);
    r = await rtdn({ oneTimeProductNotification: { notificationType: 1, purchaseToken: t2, sku: P + '.boq5' } }, 'retry-1');
    assert.equal(r.status, 500, 'Pub/Sub sends it again');
    G.down = false;
    r = await rtdn({ oneTimeProductNotification: { notificationType: 1, purchaseToken: t2, sku: P + '.boq5' } }, 'retry-1');
    assert.equal(r.status, 200);
    assert.equal(user(ANN).free_credits, before + 6);
  } finally { G.down = false; }
});

test('with a push token set, only Google\'s push URL is listened to', async () => {
  process.env.GOOGLE_PLAY_RTDN_TOKEN = 's3cret';
  try {
    const data = Buffer.from(JSON.stringify({ packageName: P, testNotification: { version: '1.0' } })).toString('base64');
    let r = await call('POST', '/api/google/notifications?token=wrong', { message: { data, messageId: 'tk1' } }, null);
    assert.equal(r.status, 403);
    r = await call('POST', '/api/google/notifications?token=s3cret', { message: { data, messageId: 'tk2' } }, null);
    assert.equal(r.status, 200);
  } finally { delete process.env.GOOGLE_PLAY_RTDN_TOKEN; }
});

test('without a service account the purchase waits, and says why', async () => {
  const saved = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT;
  delete process.env.GOOGLE_PLAY_SERVICE_ACCOUNT;
  play._setFetch(null);
  try {
    const r = await call('POST', '/api/google/purchase', { productId: P + '.boq1', purchaseToken: 'whatever' });
    assert.equal(r.status, 503);
    assert.equal(r.body.code, 'GOOGLE_NOT_CONFIGURED');
    assert.match(r.body.error, /GOOGLE_PLAY_SERVICE_ACCOUNT/);
  } finally { process.env.GOOGLE_PLAY_SERVICE_ACCOUNT = saved; }
});
