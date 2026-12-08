// "What's new in MAX": due once per account per release, only for accounts
// older than the release, and remembered on the server once shown.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

process.env.AIQS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aiqs-whatsnew-'));
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';

const express = require('express');
const db = require('./database');
const { generateToken } = require('./auth');
const whatsNew = require('./whatsNew');

const app = express();
app.use(express.json());
app.use('/api', require('./routes'));
app.use('/api/whats-new', whatsNew.router);
const server = app.listen(0);
test.after(() => server.close());

db.prepare("INSERT INTO users (id, email, password_hash, full_name, role, created_at) VALUES ('old', 'old@t.t', 'x', 'Old', 'client', '2026-06-01 09:00:00')").run();
db.prepare("INSERT INTO users (id, email, password_hash, full_name, role, created_at) VALUES ('new', 'new@t.t', 'x', 'New', 'client', ?)").run(whatsNew.CURRENT.published + ' 10:00:00');
const oldTok = generateToken({ id: 'old', email: 'old@t.t' });
const newTok = generateToken({ id: 'new', email: 'new@t.t' });

function call(method, p, token) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: server.address().port, path: p, method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token } }, (res) => {
      let buf = ''; res.on('data', (c) => (buf += c));
      res.on('end', () => { let json = null; try { json = JSON.parse(buf); } catch (e) { json = null; } resolve({ status: res.statusCode, json }); });
    });
    r.on('error', reject); r.end();
  });
}

test('an older account is due the card until it has been shown', async () => {
  let me = await call('GET', '/api/auth/me', oldTok);
  assert.strictEqual(me.json.whatsNew, whatsNew.CURRENT.id);
  const seen = await call('POST', '/api/whats-new/' + whatsNew.CURRENT.id + '/seen', oldTok);
  assert.strictEqual(seen.status, 200);
  me = await call('GET', '/api/auth/me', oldTok);
  assert.strictEqual(me.json.whatsNew, null);
  // Marking it twice is fine.
  assert.strictEqual((await call('POST', '/api/whats-new/' + whatsNew.CURRENT.id + '/seen', oldTok)).status, 200);
});

test('an account made on or after the release is not shown it', async () => {
  const me = await call('GET', '/api/auth/me', newTok);
  assert.strictEqual(me.json.whatsNew, null);
});

test('an unknown release is refused', async () => {
  assert.strictEqual((await call('POST', '/api/whats-new/nope/seen', oldTok)).status, 404);
});
