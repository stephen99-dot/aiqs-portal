// Admin → Storage: the disk is measured folder by folder; leftover temporary
// folders are swept; the server's copies of submitted drawings are deleted only
// when they reached Google Drive and are old enough, and only on request.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aiqs-disk-'));
process.env.AIQS_DATA_DIR = TMP;
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';

const db = require('./database');
require('./routes'); // migrations the sign-in check reads
const express = require('express');
const { generateToken } = require('./auth');
const disk = require('./diskUsage');

const DAY = 86400e3;
const NOW = Date.now();

function file(rel, bytes) {
  const p = path.join(TMP, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, Buffer.alloc(bytes, 1));
  return p;
}
function age(rel, ms) {
  const t = new Date(NOW - ms);
  fs.utimesSync(path.join(TMP, rel), t, t);
}
const exists = (rel) => fs.existsSync(path.join(TMP, rel));

const ADMIN = 'a0000000-0000-4000-8000-000000000001';
const CLIENT = 'c0000000-0000-4000-8000-000000000002';
db.prepare("INSERT INTO users (id, email, password_hash, full_name, role) VALUES (?, 'admin@test.local', 'x', 'Ada Admin', 'admin')").run(ADMIN);
db.prepare("INSERT INTO users (id, email, password_hash, full_name, role) VALUES (?, 'client@test.local', 'x', 'Cal Client', 'client')").run(CLIENT);

const sub = (ms) => 'sub_' + (NOW - ms) + '_' + Math.random().toString(36).slice(2, 8);
const OLD_OK = sub(60 * DAY);
const NEW_OK = sub(5 * DAY);
const OLD_FAILED = sub(90 * DAY);
const OLD_PENDING = sub(40 * DAY);
const ORPHAN = sub(100 * DAY);
for (const [id, status] of [[OLD_OK, 'ok'], [NEW_OK, 'ok'], [OLD_FAILED, 'failed: 502'], [OLD_PENDING, 'pending']]) {
  db.prepare("INSERT INTO drawing_submissions (id, user_id, submission_id, file_count, pipedream_status) VALUES (?, ?, ?, 1, ?)").run('row-' + id, CLIENT, id, status);
}

function seed() {
  file('submission-store/' + OLD_OK + '/plans.pdf', 5000);
  file('submission-store/' + OLD_OK + '/elevations.pdf', 3000);
  file('submission-store/' + NEW_OK + '/plans.pdf', 4000);
  file('submission-store/' + OLD_FAILED + '/plans.pdf', 2000);
  file('submission-store/' + OLD_PENDING + '/plans.pdf', 1500);
  file('submission-store/' + ORPHAN + '/plans.pdf', 1000);
  // Temporary working folders: old ones are waste, a fresh one may be in use.
  file('uploads/agent_dead1/page-1.png', 7000); age('uploads/agent_dead1', 2 * DAY);
  file('uploads/ocr_1700000000000_ab12c/p.png', 600); age('uploads/ocr_1700000000000_ab12c', 20 * 3600e3);
  file('uploads/agent_live/page-1.png', 900);
  file('outputs/scale_tmp_1700000000000/p.png', 800); age('outputs/scale_tmp_1700000000000', 3 * DAY);
  file('outputs/boq-delivered.xlsx', 2500);
  file('outputs/client-folder/report.pdf', 1200); age('outputs/client-folder', 30 * DAY); // not a temp name: kept
  file('branding/logo.png', 300);
}
seed();

test('the report measures every folder, the database and the disk', async () => {
  const r = await disk.report({ keepDays: 30 });
  const by = Object.fromEntries(r.folders.map((f) => [f.name, f]));
  assert.strictEqual(by['submission-store'].bytes, 16500);
  assert.strictEqual(by['submission-store'].files, 6);
  assert.strictEqual(by.uploads.bytes, 8500);
  assert.strictEqual(by.outputs.bytes, 4500);
  assert.ok(by['aiqs.db'].bytes > 0, 'database size counted');
  assert.match(by['submission-store'].about, /Submit Drawings/);
  assert.deepStrictEqual(r.folders.map((f) => f.bytes), r.folders.map((f) => f.bytes).sort((a, b) => b - a), 'largest first');
  assert.ok(r.disk === null || r.disk.total > 0);
  assert.strictEqual(r.used, r.folders.reduce((n, f) => n + f.bytes, 0));
  // Temporary leftovers: the two old uploads folders and the old outputs scratch folder.
  assert.deepStrictEqual(r.temp, { count: 3, bytes: 8400 });
});

test('submitted drawings are grouped by whether the server copy can go', async () => {
  const s = (await disk.report({ keepDays: 30 })).submissions;
  assert.strictEqual(s.keep_days, 30);
  assert.deepStrictEqual(s.deletable, { count: 1, bytes: 8000 });
  assert.deepStrictEqual(s.recent, { count: 1, bytes: 4000 });
  assert.deepStrictEqual(s.kept, { count: 2, bytes: 3500 }, 'failed and pending forwards are the only copy');
  assert.deepStrictEqual(s.unmatched, { count: 1, bytes: 1000 });
  const wider = (await disk.report({ keepDays: 3 })).submissions;
  assert.strictEqual(wider.deletable.count, 2, 'a shorter keep period frees the recent one too');
});

test('sweeping removes only old temporary folders', async () => {
  const out = await disk.sweepTemp();
  assert.deepStrictEqual(out, { count: 3, bytes: 8400 });
  assert.ok(!exists('uploads/agent_dead1'));
  assert.ok(!exists('uploads/ocr_1700000000000_ab12c'));
  assert.ok(!exists('outputs/scale_tmp_1700000000000'));
  assert.ok(exists('uploads/agent_live/page-1.png'), 'a folder a job may still be using stays');
  assert.ok(exists('outputs/boq-delivered.xlsx'));
  assert.ok(exists('outputs/client-folder/report.pdf'), 'only scratch-named folders in outputs');
  assert.deepStrictEqual(await disk.sweepTemp(), { count: 0, bytes: 0 });
});

function app() {
  const a = express();
  a.use(express.json());
  a.use('/api', require('./storageRoutes').router);
  return a;
}
async function call(a, method, url, token, body) {
  const srv = a.listen(0);
  try {
    const res = await fetch('http://127.0.0.1:' + srv.address().port + url, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  } finally { srv.close(); }
}

test('only admins can see or clean the disk', async () => {
  const a = app();
  const client = generateToken({ id: CLIENT, email: 'client@test.local', role: 'client' });
  assert.strictEqual((await call(a, 'GET', '/api/admin/storage', client)).status, 403);
  assert.strictEqual((await call(a, 'POST', '/api/admin/storage/prune-submissions', client, { older_than_days: 30 })).status, 403);
  assert.strictEqual((await call(a, 'GET', '/api/admin/storage')).status, 401);
  assert.ok(exists('submission-store/' + OLD_OK));
});

test('deleting server copies takes only drawings that reached Drive long enough ago', async () => {
  const a = app();
  const admin = generateToken({ id: ADMIN, email: 'admin@test.local', role: 'admin' });
  const r = await call(a, 'GET', '/api/admin/storage?keep_days=30', admin);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.submissions.deletable.count, 1);
  assert.strictEqual(r.body.submissions.deletable.ids, undefined, 'ids are not sent to the page');

  const out = await call(a, 'POST', '/api/admin/storage/prune-submissions', admin, { older_than_days: 30 });
  assert.strictEqual(out.status, 200);
  assert.deepStrictEqual(out.body, { count: 1, bytes: 8000, days: 30 });
  assert.ok(!exists('submission-store/' + OLD_OK));
  for (const id of [NEW_OK, OLD_FAILED, OLD_PENDING, ORPHAN]) assert.ok(exists('submission-store/' + id), id + ' kept');

  const log = db.prepare("SELECT * FROM activity_log WHERE event_type = 'storage_cleanup'").get();
  assert.match(log.title, /1 submitted drawing set$/);
  assert.match(log.detail, /more than 30 days ago/);
  assert.strictEqual(log.user_email, 'admin@test.local');
});

test('the keep period is never shorter than a week', async () => {
  const out = await disk.pruneSubmissionCopies({ olderThanDays: 1 });
  assert.strictEqual(out.days, 7);
  assert.strictEqual(out.count, 0, 'the 5-day-old copy stays');
  assert.ok(exists('submission-store/' + NEW_OK));
  // A copy whose row changed to failed after the report is not deleted.
  db.prepare("UPDATE drawing_submissions SET pipedream_status = 'failed: re-sent' WHERE submission_id = ?").run(NEW_OK);
  const later = await disk.pruneSubmissionCopies({ olderThanDays: 7, now: NOW + 30 * DAY });
  assert.strictEqual(later.count, 0);
  assert.ok(exists('submission-store/' + NEW_OK));
});

test.after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* tmp */ } });
