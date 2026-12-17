// Announcements: admin-written popups. A customer sees a live one on the
// dashboard until they close it (or it has been shown MAX_SHOWS times);
// admins, brand-new accounts, the wrong app/web placement, ended ones and —
// for the affiliate popup — anyone who has applied to be an affiliate are
// skipped. Only admins can write them, and they always start switched off.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aiqs-announcements-'));
process.env.AIQS_DATA_DIR = TMP;
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';
process.env.STRIPE_SECRET_KEY = 'sk_test_fake';

const db = require('./database');
require('./routes'); // adds the user columns the sign-in check reads
const express = require('express');
const { generateToken } = require('./auth');
const ann = require('./announcements');

const app = express();
app.use(express.json());
app.use('/api', ann.router);
const server = app.listen(0);
const BASE = 'http://127.0.0.1:' + server.address().port;
test.after(() => server.close());

let n = 0;
function makeUser({ role = 'client', daysOld = 30 } = {}) {
  n += 1;
  const id = 'ann-u-' + n;
  const created = new Date(Date.now() - daysOld * 86400000).toISOString().replace('T', ' ').slice(0, 19);
  db.prepare("INSERT INTO users (id, email, password_hash, full_name, role, created_at) VALUES (?, ?, 'x', ?, ?, ?)")
    .run(id, 'ann' + n + '@example' + n + '.test', 'Person ' + n, role, created);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}
const tokenFor = (u) => generateToken(u);
async function call(method, url, body, token) {
  const r = await fetch(BASE + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}

test('the affiliate popup is added once, as a draft that nobody sees', async () => {
  const rows = db.prepare('SELECT * FROM announcements').all();
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].id, 'affiliates-2026-12');
  assert.strictEqual(rows[0].active, 0, 'off until the admin switches it on');
  assert.strictEqual(rows[0].audience, 'not_affiliates');
  assert.strictEqual(rows[0].button_link, '/affiliates');
  const u = makeUser();
  assert.strictEqual(ann.nextFor(u.id, 'web'), null);
});

test('validate: words, limits, links and rules', () => {
  assert.match(ann.validate({}).error, /title/);
  assert.ok(ann.validate({ title: 'Hi' }).value);
  assert.match(ann.validate({ title: 'x'.repeat(91) }).error, /title under 90/);
  assert.match(ann.validate({ title: 'Hi', button_link: '/affiliates' }).error, /button some text/);
  assert.match(ann.validate({ title: 'Hi', button_label: 'Go' }).error, /link/);
  assert.match(ann.validate({ title: 'Hi', button_label: 'Go', button_link: '//evil.com' }).error, /portal page/);
  assert.match(ann.validate({ title: 'Hi', button_label: 'Go', button_link: 'http://theaiqs.co.uk' }).error, /https/);
  assert.match(ann.validate({ title: 'Hi', button_label: 'Go', button_link: 'javascript:alert(1)' }).error, /portal page/);
  assert.ok(ann.validate({ title: 'Hi', button_label: 'Go', button_link: 'https://theaiqs.co.uk/affiliates' }).value);
  assert.ok(ann.validate({ title: 'Hi', button_label: 'Go', button_link: '/affiliates?from=popup' }).value);
  assert.match(ann.validate({ title: 'Hi', audience: 'everyone_ever' }).error, /who sees/);
  assert.match(ann.validate({ title: 'Hi', placement: 'tv' }).error, /where/);
  assert.match(ann.validate({ title: 'Hi', min_account_days: -1 }).error, /0 to 365/);
  assert.strictEqual(ann.validate({ title: 'Hi', min_account_days: '' }).value.min_account_days, 1);
  assert.match(ann.validate({ title: 'Hi', ends_at: 'soon' }).error, /not a date/);
  assert.strictEqual(ann.validate({ title: 'Hi', ends_at: '2027-01-31' }).value.ends_at, '2027-01-31T23:59:59.000Z');
});

test('who sees it: customers only, old enough, right place, not after it ends, until closed', async () => {
  const admin = makeUser({ role: 'admin' });
  const at = tokenFor(admin);
  const made = await call('POST', '/api/admin/announcements', {
    title: 'New: job photos', body: 'Add site photos to any job.', button_label: 'Try it', button_link: '/projects',
    audience: 'all', placement: 'both', min_account_days: 2,
  }, at);
  assert.strictEqual(made.status, 200, JSON.stringify(made.body));
  const id = made.body.id;

  const oldie = makeUser({ daysOld: 10 });
  const newbie = makeUser({ daysOld: 1 });
  assert.strictEqual(ann.nextFor(oldie.id, 'web'), null, 'a new announcement starts switched off');

  assert.strictEqual((await call('POST', '/api/admin/announcements/' + id + '/live', { live: true }, at)).status, 200);
  const shown = await call('GET', '/api/announcements/next?placement=web', null, tokenFor(oldie));
  assert.strictEqual(shown.body.announcement.id, id);
  assert.deepStrictEqual(Object.keys(shown.body.announcement).sort(), ['body', 'button_label', 'button_link', 'highlight', 'id', 'title'], 'no rules or numbers to customers');
  assert.strictEqual(ann.nextFor(newbie.id, 'web'), null, 'too new an account');
  assert.strictEqual(ann.nextFor(admin.id, 'web'), null, 'admins preview, they are not shown it');

  // Shown three times without being closed: it stops.
  for (let i = 0; i < ann.MAX_SHOWS; i += 1) {
    assert.ok(ann.nextFor(oldie.id, 'app'), 'still due on show ' + (i + 1));
    assert.strictEqual((await call('POST', '/api/announcements/' + id + '/seen', { placement: 'app' }, tokenFor(oldie))).status, 200);
  }
  assert.strictEqual(ann.nextFor(oldie.id, 'web'), null, 'not shown a fourth time');

  // Closed: gone on every device.
  const other = makeUser({ daysOld: 40 });
  await call('POST', '/api/announcements/' + id + '/seen', { placement: 'web' }, tokenFor(other));
  assert.strictEqual((await call('POST', '/api/announcements/' + id + '/close', { outcome: 'nope' }, tokenFor(other))).status, 400);
  assert.strictEqual((await call('POST', '/api/announcements/' + id + '/close', { outcome: 'clicked' }, tokenFor(other))).status, 200);
  assert.strictEqual(ann.nextFor(other.id, 'app'), null);
  await call('POST', '/api/announcements/' + id + '/close', { outcome: 'dismissed' }, tokenFor(other));
  assert.strictEqual(db.prepare('SELECT outcome FROM announcement_views WHERE announcement_id = ? AND user_id = ?').get(id, other.id).outcome, 'clicked', 'the first answer is kept');

  // App only: not on the website.
  const third = makeUser({ daysOld: 40 });
  await call('PUT', '/api/admin/announcements/' + id, { title: 'New: job photos', placement: 'app', min_account_days: 2 }, at);
  assert.strictEqual(ann.nextFor(third.id, 'web'), null);
  assert.strictEqual(ann.nextFor(third.id, 'app').id, id);

  // Ended: nobody.
  await call('PUT', '/api/admin/announcements/' + id, { title: 'New: job photos', ends_at: '2020-01-01' }, at);
  assert.strictEqual(ann.nextFor(third.id, 'app'), null);

  // The numbers the admin sees.
  const list = await call('GET', '/api/admin/announcements', null, at);
  const row = list.body.announcements.find((a) => a.id === id);
  assert.strictEqual(row.state, 'ended');
  assert.deepStrictEqual(row.stats, { seen: 2, clicked: 1, dismissed: 0, in_app: 1 });

  // Seen by customers: kept, not deleted.
  assert.strictEqual((await call('DELETE', '/api/admin/announcements/' + id, null, at)).status, 409);
  await call('POST', '/api/admin/announcements/' + id + '/live', { live: false }, at);
  db.prepare("UPDATE announcements SET active = 0 WHERE id = ?").run(id);
});

test('the affiliate popup skips anyone who has applied, and reach counts the rest', () => {
  db.prepare("UPDATE announcements SET active = 0").run();
  ann.setLive('affiliates-2026-12', true);
  const plain = makeUser();
  const applied = makeUser();
  db.prepare("INSERT INTO affiliates (user_id, status) VALUES (?, 'pending')").run(applied.id);
  assert.strictEqual(ann.nextFor(plain.id, 'web').id, 'affiliates-2026-12');
  assert.strictEqual(ann.nextFor(applied.id, 'web'), null);

  const row = ann.adminList().find((a) => a.id === 'affiliates-2026-12');
  const expected = db.prepare(`SELECT COUNT(*) AS n FROM users u WHERE role != 'admin' AND created_at <= datetime('now', '-1 day')
    AND NOT EXISTS (SELECT 1 FROM affiliates f WHERE f.user_id = u.id)`).get().n;
  assert.strictEqual(row.reach, expected);
  assert.strictEqual(row.state, 'live');

  // Live ones come oldest first.
  const r = ann.create({ title: 'Second popup' }, null);
  ann.setLive(r.id, true);
  assert.strictEqual(ann.nextFor(plain.id, 'web').id, 'affiliates-2026-12');
  ann.close('affiliates-2026-12', plain.id, 'dismissed');
  assert.strictEqual(ann.nextFor(plain.id, 'web').id, r.id);
});

test('admin only, and a draft nobody has seen can be deleted', async () => {
  const customer = makeUser();
  const ct = tokenFor(customer);
  assert.strictEqual((await call('GET', '/api/admin/announcements', null, ct)).status, 403);
  assert.strictEqual((await call('POST', '/api/admin/announcements', { title: 'Sneaky' }, ct)).status, 403);
  assert.strictEqual((await call('GET', '/api/announcements/next')).status, 401);

  const at = tokenFor(makeUser({ role: 'admin' }));
  const bad = await call('POST', '/api/admin/announcements', { title: '' }, at);
  assert.strictEqual(bad.status, 400);
  assert.match(bad.body.error, /title/);
  const made = await call('POST', '/api/admin/announcements', { title: 'Draft' }, at);
  assert.strictEqual((await call('DELETE', '/api/admin/announcements/' + made.body.id, null, at)).status, 200);
  assert.strictEqual((await call('PUT', '/api/admin/announcements/' + made.body.id, { title: 'x' }, at)).status, 404);
});
