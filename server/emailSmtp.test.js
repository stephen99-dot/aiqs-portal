// Send from any email account (SMTP): the server is found from the address,
// Microsoft addresses are pointed at "Connect Outlook", the login is checked
// before it is saved (sealed), only public servers are reached and always
// over TLS, mail then goes out through it, and a refused password sends
// nothing to the client (never from the AI QS address) and asks the builder
// to reconnect. No real network:
// DNS and nodemailer are replaced.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

process.env.AIQS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aiqs-email-smtp-'));
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';
process.env.SMTP_USER = 'hello@platform.test';
process.env.SMTP_PASS = 'platform-pass';
delete process.env.EMAIL_TOKEN_KEY;
delete process.env.MAIL_FROM;
delete process.env.MICROSOFT_CLIENT_ID;
delete process.env.MICROSOFT_CLIENT_SECRET;

// ── nodemailer: the shared account and the builders' servers, recorded ──────
const nodemailer = require('nodemailer');
const made = [];     // transport options for builders' servers
const sharedSent = [];
const builderSent = [];
let verifyResult = null; // null = ok, else the error to throw
let sendResult = null;
nodemailer.createTransport = (opts) => {
  if (opts.auth && opts.auth.user === 'hello@platform.test') {
    return { sendMail: async (m) => { sharedSent.push(m); return { messageId: 's' }; } };
  }
  made.push(opts);
  return {
    verify: async () => { if (verifyResult) throw verifyResult; return true; },
    sendMail: async (m) => { if (sendResult) throw sendResult; builderSent.push({ opts, mail: m }); return { messageId: 'b' }; },
    close: () => {},
  };
};

const db = require('./database');
const conn = require('./emailConnection');
const mailer = require('./mailer');

// ── DNS ──────────────────────────────────────────────────────────────────────
const MX = {
  'gormleybuilds.co.uk': [{ exchange: 'aspmx.l.google.com', priority: 1 }],
  'smithjoinery.co.uk': [{ exchange: 'mx00.ionos.co.uk', priority: 10 }],
  'bigco.co.uk': [{ exchange: 'bigco-co-uk.mail.protection.outlook.com', priority: 0 }],
  'myhost.co.uk': [{ exchange: 'mx.myhost-servers.net', priority: 5 }],
};
const A = { 'internal.example.com': '10.0.0.5' };
conn._hooks.resolveMx = async (d) => { if (MX[d]) return MX[d]; throw Object.assign(new Error('nodata'), { code: 'ENODATA' }); };
conn._hooks.lookup = async (h) => [{ address: A[h] || '203.0.113.7', family: 4 }];

let n = 0;
function makeBuilder() {
  const id = 'b' + (++n);
  db.prepare("INSERT INTO users (id, email, password_hash, full_name, company, has_estimator) VALUES (?, ?, 'x', 'Sam Smith', 'Smith Joinery', 1)").run(id, 'sam' + n + '@account.test');
  return id;
}
function reset() { made.length = 0; sharedSent.length = 0; builderSent.length = 0; verifyResult = null; sendResult = null; }
const authError = () => Object.assign(new Error('Invalid login: 535 5.7.8 Username and Password not accepted'), { code: 'EAUTH', responseCode: 535 });

test('the server is found from the address', async () => {
  const gmail = await conn.detectSmtp('sam@gmail.com');
  assert.strictEqual(gmail.host, 'smtp.gmail.com');
  assert.strictEqual(gmail.port, 465);
  assert.match(gmail.app_password, /apppasswords/);
  assert.strictEqual((await conn.detectSmtp('sam@icloud.com')).host, 'smtp.mail.me.com');
  assert.strictEqual((await conn.detectSmtp('sam@btinternet.com')).host, 'mail.btinternet.com');
  assert.strictEqual((await conn.detectSmtp('sam@gormleybuilds.co.uk')).name, 'Gmail', 'Google Workspace, found by MX');
  assert.strictEqual((await conn.detectSmtp('sam@smithjoinery.co.uk')).host, 'smtp.ionos.co.uk');
  assert.strictEqual((await conn.detectSmtp('sam@hotmail.co.uk')).microsoft, true);
  assert.strictEqual((await conn.detectSmtp('sam@bigco.co.uk')).microsoft, true, 'Microsoft 365, found by MX');
  assert.deepStrictEqual(await conn.detectSmtp('sam@myhost.co.uk'), { name: null, host: 'mail.myhost.co.uk', port: 465, guessed: true });
});

test('connecting checks the login first, over TLS to a public address, and seals it', async () => {
  reset();
  const id = makeBuilder();
  const r = await conn.connectSmtp(id, { email: 'Sam@iCloud.com', password: 'abcd-efgh-ijkl-mnop' });
  assert.deepStrictEqual(r, { provider: 'smtp', email: 'sam@icloud.com', name: 'iCloud Mail', host: 'smtp.mail.me.com' });
  const o = made[0];
  assert.strictEqual(o.host, '203.0.113.7', 'connects to the address it checked');
  assert.strictEqual(o.tls.servername, 'smtp.mail.me.com', 'and checks the certificate against the name');
  assert.strictEqual(o.port, 587);
  assert.strictEqual(o.secure, false);
  assert.strictEqual(o.requireTLS, true, 'never sends the password unencrypted');
  assert.deepStrictEqual(o.auth, { user: 'sam@icloud.com', pass: 'abcd-efgh-ijkl-mnop' });

  const row = db.prepare('SELECT * FROM email_connections WHERE user_id = ?').get(id);
  assert.strictEqual(row.provider, 'smtp');
  assert.ok(!row.refresh_token.includes('abcd-efgh'), 'the password is not stored readable');
  assert.ok(conn.getActive(id));
  const st = conn.status(id);
  assert.strictEqual(st.providers.smtp.configured, true);
  assert.strictEqual(st.connection.label, 'iCloud Mail');
  assert.strictEqual(st.connection.saves_sent, false);

  // Port 465 is TLS from the first byte.
  reset();
  await conn.connectSmtp(id, { email: 'sam@gmail.com', password: 'app-password' });
  assert.strictEqual(made[0].secure, true);
  assert.strictEqual(conn.status(id).connection.saves_sent, true, 'Gmail keeps a copy in Sent');
});

test('a refused password, a Microsoft address and an internal server are turned away, and nothing is saved', async () => {
  const id = makeBuilder();
  reset();
  verifyResult = authError();
  await assert.rejects(conn.connectSmtp(id, { email: 'sam@gmail.com', password: 'my-normal-password' }), (e) => {
    assert.strictEqual(e.code, 'AUTH_FAILED');
    assert.match(e.message, /app password/);
    assert.match(e.help, /myaccount\.google\.com\/apppasswords/);
    return true;
  });
  reset();
  await assert.rejects(conn.connectSmtp(id, { email: 'sam@outlook.com', password: 'x' }), (e) => e.code === 'USE_MICROSOFT' && /Connect Outlook/.test(e.message));
  await assert.rejects(conn.connectSmtp(id, { email: 'sam@bigco.co.uk', password: 'x' }), (e) => e.code === 'USE_MICROSOFT');
  await assert.rejects(conn.connectSmtp(id, { email: 'sam@myhost.co.uk', password: 'x', host: 'internal.example.com' }), (e) => e.code === 'BAD_HOST');
  await assert.rejects(conn.connectSmtp(id, { email: 'sam@myhost.co.uk', password: 'x', host: 'localhost' }), (e) => e.code === 'BAD_HOST');
  await assert.rejects(conn.connectSmtp(id, { email: 'sam@myhost.co.uk', password: 'x', host: '127.0.0.1' }), (e) => e.code === 'BAD_HOST');
  await assert.rejects(conn.connectSmtp(id, { email: 'sam@myhost.co.uk', password: 'x', port: 22 }), (e) => e.code === 'BAD_PORT');
  await assert.rejects(conn.connectSmtp(id, { email: 'sam@myhost.co.uk', password: '' }), (e) => e.code === 'NO_PASSWORD');
  verifyResult = Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' });
  await assert.rejects(conn.connectSmtp(id, { email: 'sam@myhost.co.uk', password: 'x' }), (e) => e.code === 'NO_CONNECTION' && /mail\.myhost\.co\.uk on port 465/.test(e.message));
  assert.strictEqual(made.length, 1, 'only the last one reached a server');
  assert.strictEqual(conn.getConnection(id), null);
});

test('mail goes out through the builder\'s own server; a refused login sends nothing and asks to reconnect', async () => {
  reset();
  const id = makeBuilder();
  await conn.connectSmtp(id, { email: 'office@smithjoinery.co.uk', password: 'pw' });
  db.prepare("INSERT INTO user_branding (user_id, company_name) VALUES (?, 'Smith Joinery Ltd')").run(id);

  let r = await mailer.sendMail({ userId: id, type: 'quote_send', to: 'client@home.test', subject: 'Your quote', heading: 'Your quote', paragraphs: ['Hello'] });
  assert.strictEqual(r.via, 'smtp');
  assert.strictEqual(r.from, 'office@smithjoinery.co.uk');
  const sent = builderSent[0];
  assert.strictEqual(sent.opts.tls.servername, 'smtp.ionos.co.uk');
  assert.deepStrictEqual(sent.mail.from, { name: 'Smith Joinery Ltd', address: 'office@smithjoinery.co.uk' });
  assert.strictEqual(sent.mail.to, 'client@home.test');
  assert.strictEqual(sharedSent.length, 0);
  assert.ok(conn.getConnection(id).last_sent_at);

  // The password was changed: the client is NOT emailed from the AI QS
  // address instead; the builder is told once.
  sendResult = authError();
  r = await mailer.sendMail({ userId: id, type: 'quote_send', to: 'client@home.test', subject: 'Your quote', heading: 'Your quote', paragraphs: ['Hello'] });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.delivery, 'manual');
  assert.strictEqual(r.reason, 'NOT_CONNECTED');
  assert.strictEqual(conn.getConnection(id).status, 'needs_reconnect');
  assert.ok(!sharedSent.some((m) => m.to === 'client@home.test'), 'never sent from the platform address');
  assert.ok(sharedSent.some((m) => /Reconnect your email/.test(m.subject)), 'told to reconnect');
  assert.strictEqual(conn.getActive(id), null);
  assert.strictEqual(mailer.canSend(id), false);
});

test('the routes: detect, connect, and the plain-words errors', async () => {
  reset();
  const express = require('express');
  const { generateToken } = require('./auth');
  const app = express();
  app.use(express.json());
  app.use('/api', require('./routes'));
  app.use('/api/email-connection', require('./emailConnectionRoutes'));
  const server = app.listen(0);
  const id = makeBuilder();
  const tok = generateToken({ id, email: 'sam' + n + '@account.test' });
  const call = (method, p, body) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path: p, method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok } }, (res) => {
      let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(s || '{}') }));
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
  try {
    let r = await call('GET', '/api/email-connection/smtp/detect?email=' + encodeURIComponent('sam@yahoo.co.uk'));
    assert.strictEqual(r.json.host, 'smtp.mail.yahoo.com');
    r = await call('GET', '/api/email-connection/smtp/detect?email=sam%40hotmail.com');
    assert.strictEqual(r.json.microsoft, true);
    assert.strictEqual(r.json.microsoft_available, false);

    r = await call('POST', '/api/email-connection/smtp', { email: 'sam@hotmail.com', password: 'x' });
    assert.strictEqual(r.status, 400);
    assert.strictEqual(r.json.code, 'USE_MICROSOFT');
    verifyResult = authError();
    r = await call('POST', '/api/email-connection/smtp', { email: 'sam@yahoo.co.uk', password: 'wrong' });
    assert.strictEqual(r.status, 400);
    assert.strictEqual(r.json.code, 'AUTH_FAILED');
    assert.match(r.json.help, /yahoo/);
    verifyResult = null;
    r = await call('POST', '/api/email-connection/smtp', { email: 'sam@yahoo.co.uk', password: 'app-pass' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.connection.provider, 'smtp');
    assert.strictEqual(r.json.connection.label, 'Yahoo Mail');
    assert.strictEqual(r.json.connection.email, 'sam@yahoo.co.uk');
    assert.strictEqual(JSON.stringify(r.json).includes('app-pass'), false, 'the password never comes back');
    r = await call('GET', '/api/email-connection/status');
    assert.strictEqual(r.json.connection.status, 'active');
    r = await call('POST', '/api/email-connection/disconnect');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(conn.getConnection(id), null);
  } finally {
    server.close();
  }
});
