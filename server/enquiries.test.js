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
app.use('/api', require('./deliverableRoutes'));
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

// The public route allows 10 posts per address per 10 minutes; each test post
// comes from its own address unless one is given.
let ipCounter = 0;
async function post(url, body, token, ip) {
  const headers = { 'X-Forwarded-For': ip || ('10.0.0.' + (++ipCounter)) };
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(BASE + url, { method: 'POST', body, headers });
  let json = null;
  try { json = await r.json(); } catch (e) { /* not json */ }
  return { status: r.status, body: json };
}

async function get(url, token) {
  return fetch(BASE + url, { headers: { Authorization: 'Bearer ' + token } });
}

// The office's copy and the customer's thank-you go out side by side.
const officeMail = () => sent.find(m => /^New drawings/.test(m.subject));
const thanksTo = (addr) => sent.find(m => m.to === addr && /^Thank you/.test(m.subject));
async function until(fn, what) {
  for (let i = 0; i < 100; i++) {
    const v = fn();
    if (v) return v;
    await new Promise(r => setTimeout(r, 20));
  }
  throw new Error('timed out waiting for ' + what);
}

async function postJson(url, token, body) {
  const r = await fetch(BASE + url, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  return { status: r.status, body: await r.json() };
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

  const mail = officeMail();
  assert.ok(mail, 'office email sent');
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
});

test('the sender is thanked by email, and replies go to the office', async () => {
  sent.length = 0;
  const res = await post('/public/enquiries', website({ email: 'thanks.me@example.com' }));
  assert.strictEqual(res.status, 200);
  const mail = await until(() => thanksTo('thanks.me@example.com'), 'the thank-you email');
  assert.strictEqual(mail.replyTo, 'submissions@theaiqs.com');
  assert.strictEqual(mail.subject, 'Thank you — we\'ve received your drawings');
  assert.match(mail.text, /Thanks, Jane/);
  assert.match(mail.text, /plan\.pdf[^]*elevations\.pdf/);
  assert.match(mail.text, /usually within 24 hours/);
  assert.strictEqual(mail.attachments.length, 0, 'the drawings are not sent back');
  const row = rowBySub(res.body.submission_id);
  await until(() => db.prepare("SELECT 1 FROM submission_events WHERE submission_id = ? AND detail LIKE 'Thank-you email sent to thanks.me@example.com%'").get(row.id), 'the history entry');
});

test('two drawings with the same name are both kept and both downloadable', async () => {
  sent.length = 0;
  const res = await post('/public/enquiries', website({}, [['Plan 1.pdf', 'FIRST'], ['Plan 1.pdf', 'SECOND']]));
  assert.strictEqual(res.status, 200);
  const row = await settled(res.body.submission_id);
  assert.strictEqual((await (await get('/submissions/admin/' + row.id + '/files/0', ADMIN)).text()), 'FIRST');
  assert.strictEqual((await (await get('/submissions/admin/' + row.id + '/files/1', ADMIN)).text()), 'SECOND');
  assert.deepStrictEqual(officeMail().attachmentBodies, ['FIRST', 'SECOND']);
});

test('a website enquiry sent with a referral code tells the office who sent it', async () => {
  const referrals = require('./referrals');
  db.prepare("INSERT INTO users (id, email, password_hash, full_name, role) VALUES ('u-enq-ref', 'rory@referrer.test', 'x', 'Rory Referrer', 'client')").run();
  const code = referrals.codeFor('u-enq-ref');
  sent.length = 0;
  const res = await post('/public/enquiries', website({ email: 'ref.sender@example.com', ref: code.toLowerCase() }));
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  const row = await settled(res.body.submission_id);
  assert.strictEqual(row.referral_code, code);
  const mail = officeMail();
  assert.match(mail.subject, / — referred by Rory Referrer$/);
  assert.match(mail.text, /REFERRAL: sent by Rory Referrer \(customer\), code /);
  assert.match(mail.text, /do not charge for this job/);

  // A code nobody owns is still shown, but credits no one.
  sent.length = 0;
  const bad = await post('/public/enquiries', website({ email: 'bad.code@example.com', ref: 'NOSUCH42' }));
  await settled(bad.body.submission_id);
  assert.doesNotMatch(officeMail().subject, /referred by/);
  assert.match(officeMail().text, /Referral code typed: NOSUCH42\. It is not a code we know/);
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
    assert.deepStrictEqual(officeMail().attachments.map(a => a.filename), ['small.pdf']);
    assert.match(officeMail().text, /Too big to attach \(1\)[^]*huge\.zip/);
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
    assert.strictEqual(officeMail().to, 'office@elsewhere.test');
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

  // Bob spent a credit, so his confirmation is the "Your job is in" email —
  // not a second thank-you.
  await new Promise(r => setTimeout(r, 50));
  assert.ok(!thanksTo('bob@build.test'), 'no extra thank-you for a credit customer');

  const list = await (await get('/submissions/admin/all', ADMIN)).json();
  const item = list.submissions.find(s => s.submission_id === res.body.submission_id);
  assert.strictEqual(item.user_name, 'Bob Builder');
  assert.strictEqual(item.user_id, 'cli1');
  assert.strictEqual(item.no_account, 0);
  assert.deepStrictEqual(item.files_on_server, [true]);
});

test('an Unlimited-plan customer, who spends no credit, gets the thank-you', async () => {
  sent.length = 0;
  db.prepare("INSERT INTO users (id, email, password_hash, full_name, role, plan) VALUES ('unl1', 'una@unlimited.test', 'x', 'Una Limit', 'client', 'unlimited')").run();
  const token = generateToken({ id: 'unl1', email: 'una@unlimited.test', role: 'client' });
  const res = await post('/submissions', form({
    project_type: 'New Build', site_address: '1 Long Rd', message: DETAILS, terms_accepted: 'true',
  }, [['nb.pdf', 'NB']]), token);
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  const mail = await until(() => thanksTo('una@unlimited.test'), 'the thank-you email');
  assert.match(mail.text, /ready in your portal/);
  assert.match(mail.text, /View your projects/);
});

// ── Putting a website job into the sender's portal ──────────────────────────

async function websiteJob(email, name = 'Nina New') {
  const res = await post('/public/enquiries', website({ email, name }));
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  return settled(res.body.submission_id);
}

async function deliver(projectId) {
  const r = await fetch(BASE + '/projects/' + projectId + '/deliverables', {
    method: 'POST', headers: { Authorization: 'Bearer ' + ADMIN },
    body: form({ kind: 'marked drawings' }, [['marked.pdf', '%PDF-1.4 marked']]),
  });
  assert.strictEqual(r.status, 200, await r.text());
}

test('Create job on a website enquiry makes the sender a portal account and puts the job in it', async () => {
  const row = await websiteJob('Nina.New@Example.com');
  sent.length = 0;

  const res = await postJson('/submissions/admin/' + row.id + '/create-project', ADMIN);
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  assert.strictEqual(res.body.created, true);
  assert.strictEqual(res.body.account_created, true);
  assert.strictEqual(res.body.customer_email, 'nina.new@example.com');

  const user = db.prepare("SELECT * FROM users WHERE email = 'nina.new@example.com'").get();
  assert.ok(user, 'account made');
  assert.strictEqual(user.role, 'client');
  assert.strictEqual(user.full_name, 'Nina New');
  assert.strictEqual(user.company, 'Smith Homes');
  assert.strictEqual(user.force_password_change, 1);
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(res.body.project_id);
  assert.strictEqual(project.user_id, user.id);
  assert.strictEqual(project.project_type, 'Residential Extension');

  // The enquiry stays with the website placeholder, so it costs Nina no credit.
  const after = db.prepare('SELECT user_id, project_id FROM drawing_submissions WHERE id = ?').get(row.id);
  assert.strictEqual(after.user_id, '__website_enquiries__');
  assert.strictEqual(after.project_id, project.id);

  // Nothing is emailed until the documents go in.
  await new Promise(r => setTimeout(r, 50));
  assert.strictEqual(sent.length, 0);

  // Pressing it again links the same job rather than making another.
  const again = await postJson('/submissions/admin/' + row.id + '/create-project', ADMIN);
  assert.strictEqual(again.body.created, false);
  assert.strictEqual(again.body.project_id, project.id);
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS c FROM users WHERE email = 'nina.new@example.com'").get().c, 1);

  // Uploading the priced documents tells her the job is ready, with a link
  // that signs her in and asks for a password.
  await deliver(project.id);
  const ready = await until(() => sent.find(m => m.to === 'nina.new@example.com' && /Your job is ready/.test(m.subject)), 'the job-ready email');
  assert.match(ready.text, /Sign in & see your documents: https?:\/\/[^\s]+\/magic\?token=[0-9a-f]{64}/);
  assert.match(ready.text, /choose a password/);
  const token = ready.text.match(/magic\?token=([0-9a-f]{64})/)[1];
  const link = db.prepare('SELECT user_id, used FROM magic_links WHERE token = ?').get(token);
  assert.strictEqual(link.user_id, user.id);
  assert.strictEqual(link.used, 0);

  // The inbox moves the job to Delivered.
  assert.strictEqual(db.prepare('SELECT stage FROM drawing_submissions WHERE id = ?').get(row.id).stage, 'delivered');
});

test('a website sender who already has an account gets the job in that account, and a plain job-ready email', async () => {
  const row = await websiteJob('BOB@build.test', 'Bob Builder');
  const before = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  const res = await postJson('/submissions/admin/' + row.id + '/create-project', ADMIN);
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  assert.strictEqual(res.body.account_created, false);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS c FROM users').get().c, before);
  assert.strictEqual(db.prepare('SELECT user_id FROM projects WHERE id = ?').get(res.body.project_id).user_id, 'cli1');

  sent.length = 0;
  await deliver(res.body.project_id);
  const ready = await until(() => sent.find(m => m.to === 'bob@build.test' && /Your job is ready/.test(m.subject)), 'the job-ready email');
  assert.match(ready.text, new RegExp('Open your project: \\S+/project/' + res.body.project_id));
  assert.doesNotMatch(ready.text, /magic\?token=/);
});

test('one address can send 10 website enquiries in 10 minutes, then is asked to wait', async () => {
  for (let i = 0; i < 10; i++) {
    const r = await post('/public/enquiries', website({ name: '' }), null, '192.0.2.77');
    assert.strictEqual(r.status, 400);
  }
  const blocked = await post('/public/enquiries', website(), null, '192.0.2.77');
  assert.strictEqual(blocked.status, 429);
  assert.strictEqual((await post('/public/enquiries', website(), null, '192.0.2.78')).status, 200);
});
