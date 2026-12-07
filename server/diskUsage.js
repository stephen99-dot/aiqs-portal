// ═══ What is filling the Render disk, and what can safely go ════════════════
//
// Everything the portal keeps lives under one folder (the Render disk, mounted
// at data/). This module measures it for the admin Storage tab and clears the
// two kinds of waste:
//
//   • Leftover temporary folders. Reading a drawing renders its pages to images
//     in a scratch folder next to the upload (ocr_…, pdf_render_…, agent_…,
//     zip_…, scale_tmp_…). Each job deletes its own in a finally block, but a
//     restart, a deploy or the instance running out of memory mid-job skips
//     that, and the startup purge in chat.js only deletes files, not folders.
//     sweepTemp() removes any older than TEMP_MAX_AGE_MS; it runs at startup
//     and every few hours.
//
//   • Server copies of submitted drawings (submission-store/<submission id>).
//     submissionRoutes keeps one so a submission survives the Pipedream
//     forward failing. Once the forward succeeded (pipedream_status 'ok') the
//     drawings are in Google Drive and the copy is never read again — but it
//     was never deleted either, so every drawing set ever sent stayed on the
//     disk. These are customers' files, so they are only deleted when an admin
//     presses the button (pruneSubmissionCopies), never automatically, and
//     never for a submission whose forward failed or has not finished.
//
// Nothing here touches the database, delivered BOQs (outputs), branding,
// survey or job photos.
const fs = require('fs');
const path = require('path');
const db = require('./database');

const DATA_DIR = process.env.AIQS_DATA_DIR || (fs.existsSync('/data') ? '/data' : path.join(__dirname, '..', 'data'));
const STORE = 'submission-store';
const TEMP_MAX_AGE_MS = 12 * 3600e3;
const SWEEP_EVERY_MS = 6 * 3600e3;
// Scratch folders a job makes inside outputs/ (everything in uploads/ is
// transient: chat.js empties it of files at every start).
const TEMP_PREFIX = /^(ocr_|pdf_render_|agent_|zip_|scale_tmp_|rendered2?_|zoom_)/;

const FOLDERS = {
  [STORE]: 'Drawings customers sent with Submit Drawings — the server\'s own copy, kept in case forwarding to Google Drive fails',
  'submission-uploads': 'Submit Drawings uploads still arriving (temporary)',
  uploads: 'Files uploaded to the AI chat, projects and agent, with their working folders (temporary)',
  outputs: 'BOQs, reports and documents delivered to customers',
  'room-surveys': 'Scan a room photos and Visualiser images',
  'job-photos': 'Job photos',
  branding: 'Customer logos for their documents',
};

function dataDir() { return DATA_DIR; }

// Bytes and file count under a folder, without following links. Async, so a
// large disk does not stall other requests while it is measured.
async function folderSize(dir) {
  let bytes = 0;
  let files = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let entries;
    try { entries = await fs.promises.readdir(d, { withFileTypes: true }); } catch (e) { continue; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { stack.push(p); continue; }
      if (!e.isFile()) continue;
      try { bytes += (await fs.promises.lstat(p)).size; files++; } catch (err) { /* gone meanwhile */ }
    }
  }
  return { bytes, files };
}

async function listDirs(dir) {
  try {
    return (await fs.promises.readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch (e) { return []; }
}

async function mtimeMs(p) {
  try { return (await fs.promises.stat(p)).mtimeMs; } catch (e) { return 0; }
}

// ── Leftover temporary folders ──────────────────────────────────────────────
async function tempLeftovers({ olderThanMs = TEMP_MAX_AGE_MS, now = Date.now() } = {}) {
  const out = [];
  for (const [parent, any] of [['uploads', true], ['submission-uploads', true], ['outputs', false]]) {
    const base = path.join(DATA_DIR, parent);
    for (const name of await listDirs(base)) {
      if (!any && !TEMP_PREFIX.test(name)) continue;
      const p = path.join(base, name);
      if (now - (await mtimeMs(p)) < olderThanMs) continue; // a job may still be using it
      out.push({ path: p, ...(await folderSize(p)) });
    }
  }
  return out;
}

async function sweepTemp(opts = {}) {
  const found = await tempLeftovers(opts);
  let bytes = 0;
  let count = 0;
  for (const f of found) {
    try { await fs.promises.rm(f.path, { recursive: true, force: true }); bytes += f.bytes; count++; } catch (e) { /* next time */ }
  }
  if (count) console.log('[Storage] Removed ' + count + ' leftover temporary folder(s), ' + fmt(bytes));
  return { count, bytes };
}

// ── Server copies of submitted drawings ─────────────────────────────────────
// The folder name is the submission id, sub_<epoch ms>_<random>.
function submittedAt(name, fallbackMs) {
  const m = /^sub_(\d{12,14})_/.exec(name);
  return m ? Number(m[1]) : fallbackMs;
}

async function submissionCopies({ keepDays = 30, now = Date.now() } = {}) {
  const base = path.join(DATA_DIR, STORE);
  const names = await listDirs(base);
  const status = new Map();
  if (names.length) {
    const rows = db.prepare('SELECT submission_id, pipedream_status FROM drawing_submissions WHERE submission_id LIKE ?').all('sub_%');
    for (const r of rows) status.set(r.submission_id, r.pipedream_status || '');
  }
  const cutoff = now - keepDays * 86400e3;
  const groups = {
    deletable: { count: 0, bytes: 0, ids: [] }, // forwarded, older than keepDays
    recent: { count: 0, bytes: 0 },             // forwarded, newer
    kept: { count: 0, bytes: 0 },               // forward failed or still running: the only copy
    unmatched: { count: 0, bytes: 0 },          // no submission row
  };
  for (const name of names) {
    const p = path.join(base, name);
    const size = await folderSize(p);
    const at = submittedAt(name, await mtimeMs(p));
    const st = status.has(name) ? status.get(name) : null;
    const g = st === null ? groups.unmatched : st !== 'ok' ? groups.kept : at < cutoff ? groups.deletable : groups.recent;
    g.count++;
    g.bytes += size.bytes;
    if (g.ids) g.ids.push(name);
  }
  return groups;
}

async function pruneSubmissionCopies({ olderThanDays, now = Date.now() } = {}) {
  const days = Math.max(7, Math.floor(Number(olderThanDays) || 0));
  const { deletable } = await submissionCopies({ keepDays: days, now });
  let bytes = 0;
  let count = 0;
  for (const id of deletable.ids) {
    // Belt and braces: re-read the row right before deleting.
    const row = db.prepare('SELECT pipedream_status FROM drawing_submissions WHERE submission_id = ?').get(id);
    if (!row || row.pipedream_status !== 'ok') continue;
    const p = path.join(DATA_DIR, STORE, id);
    const size = await folderSize(p);
    try { await fs.promises.rm(p, { recursive: true, force: true }); bytes += size.bytes; count++; } catch (e) { /* skip */ }
  }
  return { count, bytes, days };
}

// ── The whole picture ───────────────────────────────────────────────────────
async function diskSpace() {
  try {
    const s = await fs.promises.statfs(DATA_DIR);
    return { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
  } catch (e) { return null; }
}

let running = null;
function report({ keepDays = 30 } = {}) {
  if (running) return running;
  running = (async () => {
    const folders = [];
    let dbBytes = 0;
    let otherFiles = { bytes: 0, files: 0 };
    let entries = [];
    try { entries = await fs.promises.readdir(DATA_DIR, { withFileTypes: true }); } catch (e) { /* empty */ }
    for (const e of entries) {
      const p = path.join(DATA_DIR, e.name);
      if (e.isDirectory()) {
        folders.push({ name: e.name, about: FOLDERS[e.name] || '', ...(await folderSize(p)) });
      } else if (e.isFile()) {
        let size = 0;
        try { size = (await fs.promises.lstat(p)).size; } catch (err) { /* gone */ }
        if (/^aiqs\.db(-wal|-shm)?$/.test(e.name)) dbBytes += size;
        else { otherFiles.bytes += size; otherFiles.files++; }
      }
    }
    folders.push({ name: 'aiqs.db', about: 'The database: accounts, projects, chats, rates and settings', bytes: dbBytes, files: 1 });
    if (otherFiles.files) folders.push({ name: '(other files)', about: '', ...otherFiles });
    folders.sort((a, b) => b.bytes - a.bytes);
    const temp = await tempLeftovers();
    const copies = await submissionCopies({ keepDays });
    delete copies.deletable.ids;
    return {
      measured_at: new Date().toISOString(),
      disk: await diskSpace(),
      used: folders.reduce((n, f) => n + f.bytes, 0),
      folders,
      temp: { count: temp.length, bytes: temp.reduce((n, f) => n + f.bytes, 0) },
      submissions: { keep_days: keepDays, ...copies },
    };
  })().finally(() => { running = null; });
  return running;
}

function fmt(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1e9) return (n / 1e9).toFixed(2) + ' GB';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + ' MB';
  return Math.round(n / 1e3) + ' KB';
}

// Start-up and every few hours. Timers are unref'd so they never hold the
// process open (tests, scripts).
function startSweeper() {
  const run = () => sweepTemp().catch((e) => console.warn('[Storage] sweep failed:', e.message));
  setTimeout(run, 60e3).unref();
  setInterval(run, SWEEP_EVERY_MS).unref();
}

module.exports = { report, sweepTemp, pruneSubmissionCopies, submissionCopies, tempLeftovers, startSweeper, folderSize, dataDir, fmt, TEMP_MAX_AGE_MS };
