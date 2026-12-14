// New drawings, without Pipedream: a website enquiry (POST /api/public/enquiries)
// and a portal submission each land in the Submissions inbox with their files
// kept on the server, and the office is emailed with the drawings attached.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aiqs-enquiries-'));
process.env.AIQS_DATA_DIR = TMP;
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';
process.env.SMTP_USER = 'hello@platform.test';
process.env.SMTP_PASS = 'smtp-pass';
delete process.env.ENQUIRY_EMAIL;
delete process.env.ENQUIRY_ATTACH_LIMIT_MB;

// Platform mail goes through nodemailer: record it instead.
const nodemailer = require('nodemailer');
const sent = [];
let failNextSend = false;
nodemailer.createTransport = () => ({
  sendMail: async (m) => {
    if (failNextSend) { failNextSend = false; throw new Error('smtp down'); }
    // Read the attachments now: the test may delete the store afterwards.
    m.attachmentBodies = (m.attachments || []).map(a => (a.path ? fs.readFileSync(a.path).toString() : null));
    sent.push(m);
    return { messageId: 'x' };
  },
});

const db = require('./database');
const express = require('express');
const { authMiddleware, generateToken } = require('./auth');
const submissionRoutes = require('./submissionRoutes');

const app = express();
app.use(express.json());
app.use('/api', require('./enquiryRoutes'));
app.use('/api/submissions', authMiddleware, submissionRoutes);
const server = app.listen(0);
const BASE = 'http://127.0.0.1:' + server.address().port + '/api';
test.after(() => { server.close(); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* tmp */ } });

db.prepare("INSERT INTO users (id, email, password_hash, full_name, role) VALUES ('admin1', 'boss@aiqs.test', 'x', 'Boss', 'admin')").run();
db.prepare("INSERT INTO users (id, email, password_hash, full_name, company, phone, role, free_credits) VALUES ('cli1', 'bob@build.test', 'x', 'Bob Builder', 'Bob Ltd', '0700', 'client', 3)").run();
const ADMIN = generateToken({ id: 'admin1', email: 'boss@aiqs.test', role: 'admin' });
const CLIENT = generateToken({ id: 'cli1', email: 'bob@build.test', role: 'client' });

const DETAILS = 'Single storey rear extension, 4m x 5m, flat roof with two rooflights.';

function form(fields, files) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  for (const [name, body] of files) fd.append('files', new Blob([body]), name);
  return fd;
}

async function post(url, body, token) {
  const r = await fetch(BASE + url, { method: 'POST', body, headers: token ? { Authorization: 'Bearer ' + token } : {} });
  let json = null;
  try { json = await r.json(); } catch (e) { /* not json */ }
  return { status: r.status, body: json };
}

async function get(url, token) {
  return fetch(BASE + url, { headers: { Authorization: 'Bearer ' + token } });
}

const rowBySub = (subId) => db.prepare('SELECT * FROM drawing_submissions WHERE submission_id = ?').get(subId);

// The email goes in the background; wait for its result on the row.
async function settled(subId) {
  for (let i = 0; i < 100; i++) {
    const row = rowBySub(subId);
    if (row && row.pipedream_status !== 'pending') return row;
    await new Promise(r => setTimeout(r, 20));
  }
  throw new Error('email never settled for ' + subId);
}

const website = (extra = {}, files = [['plan.pdf', 'PLAN-BYTES'], ['elevations.pdf', 'ELEV-BYTES']]) => form({
  name: 'Jane Smith', email: 'jane@example.com', phone: '07700 900123', company: 'Smith Homes',
  project_type: 'Residential Extension', message: DETAILS, website: '', ...extra,
}, files);

test('a website enquiry is kept, emailed to submissions@ with the drawings attached, and shown in the inbox', async () => {
  sent.length = 0;
  const res = await post('/public/enquiries', website());
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  assert.ok(res.body.success);
  const subId = res.body.submission_id;

  const row = await settled(subId);
  assert.strictEqual(row.source, 'website');
  assert.strictEqual(row.user_id, '__website_enquiries__');
  assert.strictEqual(row.contact_name, 'Jane Smith');
  assert.strictEqual(row.contact_email, 'jane@example.com');
  assert.strictEqual(row.stage, 'new');
  assert.strictEqual(row.pipedream_status, 'ok');
  assert.deepStrictEqual(JSON.parse(row.file_names), ['plan.pdf', 'elevations.pdf']);

  assert.strictEqual(sent.length, 1);
  const mail = sent[0];
  assert.strictEqual(mail.to, 'submissions@theaiqs.com');
  assert.strictEqual(mail.replyTo, 'jane@example.com');
  assert.match(mail.subject, /New drawings: Residential Extension — Jane Smith/);
  assert.deepStrictEqual(mail.attachments.map(a => a.filename), ['plan.pdf', 'elevations.pdf']);
  assert.deepStrictEqual(mail.attachmentBodies, ['PLAN-BYTES', 'ELEV-BYTES']);
  assert.match(mail.text, /07700 900123/);
  assert.match(mail.text, /rooflights/);
  assert.match(mail.html, /white-space:pre-line/);

  // The inbox shows the sender, not the placeholder account.
  const list = await (await get('/submissions/admin/all', ADMIN)).json();
  const item = list.submissions.find(s => s.submission_id === subId);
  assert.ok(item, 'in the inbox');
  assert.strictEqual(item.user_name, 'Jane Smith');
  assert.strictEqual(item.user_email, 'jane@example.com');
  assert.strictEqual(item.user_company, 'Smith Homes');
  assert.strictEqual(item.no_account, 1);
  assert.strictEqual(item.user_id, null);
  assert.deepStrictEqual(item.files_on_server, [true, true]);
  assert.ok(list.sources.some(s => s.key === 'website'));

  // Each drawing downloads from the server's copy, under its own name.
  const dl = await get('/submissions/admin/' + item.id + '/files/1', ADMIN);
  assert.strictEqual(dl.status, 200);
  assert.strictEqual(await dl.text(), 'ELEV-BYTES');
  assert.match(dl.headers.get('content-disposition') || '', /elevations\.pdf/);
  assert.strictEqual((await get('/submissions/admin/' + item.id + '/files/5', ADMIN)).status, 404);
  assert.strictEqual((await get('/submissions/admin/' + item.id + '/files/0', CLIENT)).status, 403);

  // No portal account, so no portal job to create.
  const cp = await fetch(BASE + '/submissions/admin/' + item.id + '/create-project', { method: 'POST', headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' }, body: '{}' });
  assert.strictEqual(cp.status, 400);
  assert.match((await cp.json()).error, /website/);
});

test('two drawings with the same name are both kept and both downloadable', async () => {
  sent.length = 0;
  const res = await post('/public/enquiries', website({}, [['Plan 1.pdf', 'FIRST'], ['Plan 1.pdf', 'SECOND']]));
  assert.strictEqual(res.status, 200);
  const row = await settled(res.body.submission_id);
  assert.strictEqual((await (await get('/submissions/admin/' + row.id + '/files/0', ADMIN)).text()), 'FIRST');
  assert.strictEqual((await (await get('/submissions/admin/' + row.id + '/files/1', ADMIN)).text()), 'SECOND');
  assert.deepStrictEqual(sent[0].attachmentBodies, ['FIRST', 'SECOND']);
});

test('a website enquiry is refused without the essentials, and nothing is kept', async () => {
  const before = db.prepare('SELECT COUNT(*) AS c FROM drawing_submissions').get().c;
  assert.strictEqual((await post('/public/enquiries', website({}, []))).status, 400);
  assert.strictEqual((await post('/public/enquiries', website({ message: 'too short' }))).status, 400);
  assert.strictEqual((await post('/public/enquiries', website({ email: 'not-an-email' }))).status, 400);
  assert.strictEqual((await post('/public/enquiries', website({ name: '' }))).status, 400);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS c FROM drawing_submissions').get().c, before);
});

test('a bot that fills the hidden field is told "thanks" and nothing is kept or sent', async () => {
  sent.length = 0;
  const before = db.prepare('SELECT COUNT(*) AS c FROM drawing_submissions').get().c;
  const res = await post('/public/enquiries', website({ website: 'http://spam.example' }));
  assert.strictEqual(res.status, 200);
  assert.ok(res.body.success);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS c FROM drawing_submissions').get().c, before);
  await new Promise(r => setTimeout(r, 50));
  assert.strictEqual(sent.length, 0);
});

test('a file too big to attach is listed in the email and stays on the server', async () => {
  sent.length = 0;
  process.env.ENQUIRY_ATTACH_LIMIT_MB = String(1000 / (1024 * 1024)); // 1,000 bytes
  try {
    const res = await post('/public/enquiries', website({}, [['huge.zip', 'Z'.repeat(5000)], ['small.pdf', 'SMALL']]));
    assert.strictEqual(res.status, 200);
    const row = await settled(res.body.submission_id);
    assert.deepStrictEqual(sent[0].attachments.map(a => a.filename), ['small.pdf']);
    assert.match(sent[0].text, /Too big to attach \(1\)[^]*huge\.zip/);
    // Not 'ok': the server's copy is the only full set, so the Storage tab must not clear it.
    assert.strictEqual(row.pipedream_status, 'emailed: 1 file(s) only on the server');
    assert.strictEqual((await (await get('/submissions/admin/' + row.id + '/files/0', ADMIN)).text()).length, 5000);
  } finally {
    delete process.env.ENQUIRY_ATTACH_LIMIT_MB;
  }
});

test('when the email fails the enquiry is still in the inbox, marked failed', async () => {
  sent.length = 0;
  failNextSend = true;
  const res = await post('/public/enquiries', website());
  assert.strictEqual(res.status, 200);
  const row = await settled(res.body.submission_id);
  assert.match(row.pipedream_status, /^failed: email not sent/);
  assert.strictEqual(row.stage, 'new');
  assert.ok(fs.existsSync(path.join(TMP, 'submission-store', res.body.submission_id, 'plan.pdf')));
});

test('ENQUIRY_EMAIL sends them somewhere else', async () => {
  sent.length = 0;
  process.env.ENQUIRY_EMAIL = 'office@elsewhere.test';
  try {
    const res = await post('/public/enquiries', website());
    await settled(res.body.submission_id);
    assert.strictEqual(sent[0].to, 'office@elsewhere.test');
  } finally {
    delete process.env.ENQUIRY_EMAIL;
  }
});

test('a portal submission is charged a credit, shown in the inbox and emailed with its drawings', async () => {
  sent.length = 0;
  const res = await post('/submissions', form({
    project_type: 'Loft Conversion', site_address: '12 High St, Glasgow', message: DETAILS, terms_accepted: 'true',
  }, [['loft.pdf', 'LOFT-BYTES']]), CLIENT);
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  assert.strictEqual(res.body.credits_remaining, 2);

  const row = await settled(res.body.submission_id);
  assert.strictEqual(row.source, 'portal');
  assert.strictEqual(row.user_id, 'cli1');
  assert.strictEqual(row.pipedream_status, 'ok');

  // (The customer's own "credit used" email may go out too.)
  const mails = sent.filter(m => /New drawings/.test(m.subject));
  assert.strictEqual(mails.length, 1);
  const mail = mails[0];
  assert.strictEqual(mail.to, 'submissions@theaiqs.com');
  assert.strictEqual(mail.replyTo, 'bob@build.test');
  assert.match(mail.subject, /Loft Conversion — Bob Builder — 12 High St, Glasgow/);
  assert.deepStrictEqual(mail.attachmentBodies, ['LOFT-BYTES']);
  assert.match(mail.text, /BOQ credits left after this job: 2/);

  const list = await (await get('/submissions/admin/all', ADMIN)).json();
  const item = list.submissions.find(s => s.submission_id === res.body.submission_id);
  assert.strictEqual(item.user_name, 'Bob Builder');
  assert.strictEqual(item.user_id, 'cli1');
  assert.strictEqual(item.no_account, 0);
  assert.deepStrictEqual(item.files_on_server, [true]);
});
