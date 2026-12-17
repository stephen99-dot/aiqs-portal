// News and offers by push: only accounts that said yes in the app get them
// (Apple 4.5.4), on Android's "news" channel, never job alerts' "jobs"; the
// admin tests on their own phone first, sees who a send would reach, and
// cannot fire two sends back to back.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aiqs-promopush-'));
process.env.AIQS_DATA_DIR = TMP;
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';
delete process.env.APNS_KEY;
delete process.env.FCM_SERVICE_ACCOUNT;

const db = require('./database');
require('./routes'); // adds the user columns the sign-in check reads
const express = require('express');
const { generateToken } = require('./auth');
const push = require('./pushNotifications');
const promo = require('./promoPush');

const app = express();
app.use(express.json());
app.use('/api', promo.router);
const server = app.listen(0);
const BASE = 'http://127.0.0.1:' + server.address().port;
test.after(() => server.close());

let n = 0;
function makeUser(role = 'client') {
  n += 1;
  const id = 'pp-u-' + n;
  db.prepare("INSERT INTO users (id, email, password_hash, full_name, role) VALUES (?, ?, 'x', ?, ?)").run(id, 'pp' + n + '@ex' + n + '.test', 'P ' + n, role);
  return { id, token: generateToken({ id, email: 'pp' + n + '@ex' + n + '.test', role }) };
}
function phone(userId, platform = 'ios') {
  const token = platform === 'android' ? 'f'.repeat(20) + ':' + 'A'.repeat(120) + n + userId : (userId + 'aaaa').replace(/[^0-9a-f]/g, 'a').padEnd(64, 'b') + n;
  db.prepare('INSERT INTO push_devices (token, user_id, platform) VALUES (?, ?, ?)').run(token + Math.random().toString(16).slice(2), userId, platform);
}
async function call(method, url, body, token) {
  const r = await fetch(BASE + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const calls = [];
promo.setSenderForTests(async (userId, note) => {
  calls.push({ userId, ...note });
  const devices = db.prepare('SELECT COUNT(*) AS n FROM push_devices WHERE user_id = ?').get(userId).n;
  return { configured: true, devices, sent: devices, dropped: 0, failed: 0, reasons: [] };
});

test('Android: news goes to its own channel at normal priority; job alerts unchanged', () => {
  const tok = 'x'.repeat(120);
  assert.strictEqual(push.buildFcmMessage(tok, { title: 't', body: 'b' }).message.android.notification.channel_id, 'jobs');
  assert.strictEqual(push.buildFcmMessage(tok, { title: 't', body: 'b' }).message.android.priority, 'HIGH');
  const news = push.buildFcmMessage(tok, { title: 't', body: 'b', channel: 'news' }).message.android;
  assert.deepStrictEqual(news, { priority: 'NORMAL', notification: { channel_id: 'news' } });
  assert.strictEqual(push.buildFcmMessage(tok, { title: 't', body: 'b', channel: 'ads' }).message.android.notification.channel_id, 'jobs', 'unknown channels fall back');
});

test('the yes/no is per account: not asked, yes, then no from the menu', async () => {
  const u = makeUser();
  assert.strictEqual((await call('GET', '/api/push/promo', null, u.token)).body.consent, null);
  assert.strictEqual((await call('PUT', '/api/push/promo', { consent: 'yes' }, u.token)).status, 400);
  assert.strictEqual((await call('PUT', '/api/push/promo', { consent: true, source: 'card' }, u.token)).body.consent, true);
  assert.strictEqual((await call('PUT', '/api/push/promo', { consent: false, source: 'menu' }, u.token)).body.consent, false);
  const row = db.prepare('SELECT * FROM promo_push_consent WHERE user_id = ?').get(u.id);
  assert.strictEqual(row.source, 'menu');
  assert.strictEqual((await call('GET', '/api/push/promo')).status, 401);
});

test('validate: short enough for a lock screen, and a tap opens an app page', () => {
  assert.match(promo.validate({}).error, /title/);
  assert.match(promo.validate({ title: 'Hi' }).error, /message/);
  assert.match(promo.validate({ title: 'x'.repeat(61), body: 'b' }).error, /title under 60/);
  assert.match(promo.validate({ title: 'Hi', body: 'x'.repeat(181) }).error, /body under 180/);
  assert.match(promo.validate({ title: 'Hi', body: 'b', path: 'https://evil.example' }).error, /starting with \//);
  assert.match(promo.validate({ title: 'Hi', body: 'b', path: '//evil.example' }).error, /starting with \//);
  assert.strictEqual(promo.validate({ title: 'Hi', body: 'b' }).value.path, '/dashboard');
});

test('a send reaches only phones of accounts that said yes, on the news channel', async () => {
  const admin = makeUser('admin');
  const yes1 = makeUser(); phone(yes1.id); phone(yes1.id, 'android');
  const yes2 = makeUser(); phone(yes2.id);
  const no = makeUser(); phone(no.id);
  const unasked = makeUser(); phone(unasked.id);
  const yesNoPhone = makeUser();
  // From the earlier test: one account said no, without a phone.
  promo.setConsent(yes1.id, true, 'card');
  promo.setConsent(yes2.id, true, 'menu');
  promo.setConsent(no.id, false, 'card');
  promo.setConsent(yesNoPhone.id, true, 'card');

  const customer = await call('GET', '/api/admin/push/promo', null, yes1.token);
  assert.strictEqual(customer.status, 403);
  const over = await call('GET', '/api/admin/push/promo', null, admin.token);
  assert.strictEqual(over.status, 200);
  assert.deepStrictEqual(over.body.audience, { accounts: 2, devices: 3, iphone: 2, android: 1, said_yes: 3, said_no: 2, app_accounts: 4, not_asked: 1 });
  assert.deepStrictEqual(over.body.setup, { iphone: false, android: false });

  // The admin's own test goes only to the admin.
  calls.length = 0;
  const t = await call('POST', '/api/admin/push/promo/test', { title: 'Earn 20% with AI QS', body: 'Tap to see how.', path: '/affiliates' }, admin.token);
  assert.strictEqual(t.status, 200);
  assert.deepStrictEqual(calls.map((c) => c.userId), [admin.id]);
  assert.strictEqual(calls[0].channel, 'news');
  assert.match(t.body.message, /No phone is registered/);

  // A stale page is stopped before it sends.
  const stale = await call('POST', '/api/admin/push/promo/send', { title: 'Earn 20% with AI QS', body: 'Tap to see how.', path: '/affiliates', expected: 5 }, admin.token);
  assert.strictEqual(stale.status, 409);
  assert.strictEqual(stale.body.accounts, 2);

  calls.length = 0;
  const r = promo.startSend({ title: 'Earn 20% with AI QS', body: 'Tap to see how.', path: '/affiliates', expected: 2 }, admin.id);
  assert.ok(r.id);
  await r.done;
  assert.deepStrictEqual(calls.map((c) => c.userId).sort(), [yes1.id, yes2.id].sort());
  assert.ok(calls.every((c) => c.channel === 'news' && c.path === '/affiliates' && c.title === 'Earn 20% with AI QS'));
  const sendRow = db.prepare('SELECT * FROM promo_push_sends WHERE id = ?').get(r.id);
  assert.strictEqual(sendRow.status, 'sent');
  assert.strictEqual(sendRow.accounts, 2);
  assert.strictEqual(sendRow.sent, 3);

  // Not again straight away.
  const again = await call('POST', '/api/admin/push/promo/send', { title: 'Again', body: 'b', path: '/affiliates' }, admin.token);
  assert.strictEqual(again.status, 429);
  const hist = await call('GET', '/api/admin/push/promo', null, admin.token);
  assert.strictEqual(hist.body.sends[0].title, 'Earn 20% with AI QS');
});

test('someone who says no mid-send is skipped; nobody to send to is refused', async () => {
  db.prepare('DELETE FROM promo_push_sends').run();
  const a = makeUser(); phone(a.id);
  const b = makeUser(); phone(b.id);
  db.prepare('DELETE FROM promo_push_consent').run();
  promo.setConsent(a.id, true, 'card');
  promo.setConsent(b.id, true, 'card');
  calls.length = 0;
  promo.setSenderForTests(async (userId, note) => {
    calls.push({ userId, ...note });
    promo.setConsent(b.id, false, 'menu'); // b turns it off while a's goes out
    return { configured: true, devices: 1, sent: 1, dropped: 0, failed: 0 };
  });
  const r = promo.startSend({ title: 'T', body: 'B' }, null);
  await r.done;
  assert.strictEqual(calls.length, 1);
  db.prepare('DELETE FROM promo_push_sends').run();
  db.prepare('DELETE FROM promo_push_consent').run();
  assert.strictEqual(promo.startSend({ title: 'T', body: 'B' }, null).error, 'nobody');
});
