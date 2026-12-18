// ═══════════════════════════════════════════════════════════════════════════════
// ROOM SURVEYS — server/roomSurveyRoutes.js   (mounted at /api/surveys)
//
// "Scan a room", done properly. A survey is one property visit; each room in
// it keeps its photographs, dimensions, openings, features, finishes,
// condition, notes and the quantities derived from them — so the builder can
// walk a house room by room on the phone, come back to it on the laptop, hand
// it to MAX to price, send it with the drawings, or give the customer a
// report.
//
//   Surveys    GET /, POST /, GET /:id, PATCH /:id, DELETE /:id
//              POST /:id/price   (MAX prices the whole job: the brief plus the measured rooms)
//   Rooms      POST /:id/rooms, GET /rooms/:roomId, PATCH /rooms/:roomId, DELETE /rooms/:roomId
//   Photos     POST /rooms/:roomId/photos (multipart photos[]), PATCH/DELETE /photos/:id,
//              GET /photos/:id/file|thumb?t=   (link-token, so <img src> works)
//   Notes      POST /rooms/:roomId/notes, DELETE /rooms/:roomId/notes/:noteId
//   AI         POST /rooms/:roomId/analyse   (MAX on for the account)
//              POST /rooms/:roomId/price     (MAX: the small-job pricer, quantities as ground truth)
//   LiDAR      POST /rooms/:roomId/roomplan  (Apple RoomPlan JSON: measured walls, openings)
//   Exports    GET /:id/report.pdf, GET /:id/schedule.xlsx, GET /:id/plan.pdf
//
// Every row carries user_id and every query is scoped to it.
// ═══════════════════════════════════════════════════════════════════════════════

const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const db = require('./database');
const { authMiddleware, signLink, verifyLink } = require('./auth');
const rollout = require('./maxRollout');
const G = require('./surveyGeometry');

const router = express.Router();

const DATA_DIR = process.env.AIQS_DATA_DIR || (fs.existsSync('/data') ? '/data' : path.join(__dirname, '..', 'data'));
const photosDir = path.join(DATA_DIR, 'room-surveys');
if (!fs.existsSync(photosDir)) fs.mkdirSync(photosDir, { recursive: true });

const MAX_PHOTOS_PER_ROOM = 24;
const LINK_TTL = 2 * 60 * 60;
const KINDS = ['corner', 'wall', 'floor', 'ceiling', 'detail', 'general', 'render'];
// 'render' is made by the server (a finished-room render of another photo), never uploaded as such.
const UPLOAD_KINDS = KINDS.filter((k) => k !== 'render');
const JSON_COLS = ['walls', 'openings', 'features', 'finishes', 'hazards', 'assumptions', 'notes', 'quantities', 'capture', 'wall_fixes', 'plan_place'];

let _sharp;
function getSharp() { if (_sharp === undefined) { try { _sharp = require('sharp'); } catch (e) { _sharp = null; } } return _sharp; }

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, photosDir),
  filename: (req, file, cb) => cb(null, uuidv4() + ((path.extname(file.originalname || '') || '.jpg').toLowerCase().slice(0, 6))),
});
const upload = multer({ storage, limits: { fileSize: 12 * 1024 * 1024, files: 10 }, fileFilter: (req, file, cb) => cb(null, /^image\//.test(file.mimetype || '')) });
const uploadJson = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } });

const linkFor = (surveyId) => signLink('survey:' + surveyId, LINK_TTL);
const clean = (v, n) => (v == null ? null : String(v).replace(/\s+/g, ' ').trim().slice(0, n) || null);
const numOrNull = (v) => { if (v === '' || v == null) return null; const n = parseFloat(v); return Number.isFinite(n) ? Math.round(n * 100) / 100 : null; };

// ── Photo bytes: a link token in the query string, or a signed-in owner ──────
function photoAccess(req, res, next) {
  const photo = db.prepare('SELECT * FROM survey_photos WHERE id = ?').get(req.params.id);
  if (!photo) return res.status(404).end();
  if (req.query.t && verifyLink(req.query.t, 'survey:' + photo.survey_id)) { req.photo = photo; return next(); }
  return authMiddleware(req, res, () => {
    if (!req.user || (req.user.id !== photo.user_id && req.user.role !== 'admin')) return res.status(404).end();
    req.photo = photo; next();
  });
}
function streamFile(res, filename, mime) {
  const fp = path.join(photosDir, path.basename(filename));
  if (!fs.existsSync(fp)) return res.status(404).end();
  res.setHeader('Content-Type', mime || 'image/jpeg');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  const s = fs.createReadStream(fp);
  s.on('error', () => { if (!res.headersSent) res.status(404).end(); else res.destroy(); });
  s.pipe(res);
}
router.get('/photos/:id/file', photoAccess, (req, res) => streamFile(res, req.photo.filename, req.photo.mime));
router.get('/photos/:id/thumb', photoAccess, (req, res) => streamFile(res, req.photo.thumb_filename || req.photo.filename, req.photo.thumb_filename ? 'image/jpeg' : req.photo.mime));

router.use(authMiddleware);
// Scan a room is part of the MAX packages (maxPlans.js): a signed-in account
// without MAX gets a 403 with code MAX_NOT_ENABLED on everything from here on,
// and the website shows the plans instead of the surveys.
router.use(rollout.requireMax);

// ── Row helpers ──────────────────────────────────────────────────────────────
function getSurvey(id, userId) { return db.prepare('SELECT * FROM room_surveys WHERE id = ? AND user_id = ?').get(id, userId); }
function getRoom(id, userId) { return db.prepare('SELECT * FROM survey_rooms WHERE id = ? AND user_id = ?').get(id, userId); }
function roomPhotos(roomId) { return db.prepare('SELECT * FROM survey_photos WHERE room_id = ? ORDER BY sort_order ASC, created_at ASC').all(roomId); }
function surveyRooms(surveyId) { return db.prepare('SELECT * FROM survey_rooms WHERE survey_id = ? ORDER BY sort_order ASC, created_at ASC').all(surveyId); }

function statusOf(row, q) {
  if (row.estimate_id) return 'priced';
  if ((q && q.complete) || row.analysed_at) return 'surveyed';
  return 'draft';
}
function photoOut(p, token) {
  const t = token ? '?t=' + encodeURIComponent(token) : '';
  return { id: p.id, room_id: p.room_id, kind: p.kind || 'general', caption: p.caption || '', ai_notes: p.ai_notes || '', width: p.width, height: p.height, file_size: p.file_size, created_at: p.created_at, render_of: p.render_of || null, render_prompt: p.render_prompt || null, url: '/api/surveys/photos/' + p.id + '/file' + t, thumb_url: '/api/surveys/photos/' + p.id + '/thumb' + t };
}
function roomOut(row, photos, token, extra) {
  const q = G.quantities(row);
  const out = { ...row };
  for (const k of JSON_COLS) out[k] = G.parseJson(row[k], k === 'finishes' || k === 'capture' || k === 'plan_place' ? null : []);
  out.quantities = q;
  out.status = statusOf(row, q);
  out.has_capture = !!row.capture;
  // A scanned room carries its plan (walls in place, openings on them,
  // furniture, any wall taped since) so the sketch and the 3D view can draw
  // the real shape; the scan check (what to look at again) and what the
  // scanner saw in the room, measured, for pricing.
  // Doors and windows the builder has corrected are drawn as they say.
  out.plan = row.capture ? G.planFromCapture(G.parseJson(row.capture, null), row.name, { fixes: row.wall_fixes, openings: row.openings }) : null;
  out.scan_check = out.plan ? G.scanCheck(row, out.plan) : null;
  out.fittings = out.plan ? G.fittingsOf(out.plan, row) : null;
  delete out.capture;
  out.photos = (photos || []).map((p) => photoOut(p, token));
  out.photo_count = out.photos.length;
  out.cover_thumb = out.photos.length ? out.photos[0].thumb_url : null;
  out.layout = G.layoutOpenings(row);
  out.outline = out.plan ? { points: out.plan.outline, bounds: out.plan.bounds } : G.outlineOf(row);
  return { ...out, ...(extra || {}) };
}
function surveyTotals(rooms) {
  const t = { rooms: rooms.length, floor_m2: 0, wall_net_m2: 0, ceiling_m2: 0, perimeter_m: 0, doors: 0, windows: 0, photos: 0, priced: 0, surveyed: 0 };
  for (const r of rooms) {
    const q = r.quantities || {};
    t.floor_m2 += q.floor_m2 || 0; t.wall_net_m2 += q.wall_net_m2 || 0; t.ceiling_m2 += q.ceiling_m2 || 0; t.perimeter_m += q.perimeter_m || 0;
    t.doors += q.doors || 0; t.windows += q.windows || 0; t.photos += r.photo_count || 0;
    if (r.status === 'priced') t.priced++; if (r.status !== 'draft') t.surveyed++;
  }
  for (const k of ['floor_m2', 'wall_net_m2', 'ceiling_m2', 'perimeter_m']) t[k] = Math.round(t[k] * 100) / 100;
  return t;
}
function estimateOf(s, userId) {
  if (!s || !s.estimate_id) return null;
  try { return db.prepare('SELECT id, quote_number, status, grand_total, net_total, currency FROM quotes WHERE id = ? AND user_id = ?').get(s.estimate_id, userId) || null; } catch (e) { return null; }
}
function touchSurvey(id) { try { db.prepare('UPDATE room_surveys SET updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(id); } catch (e) { /* fine */ } }

// Write a room's fields (JSON columns stringified), recompute the quantities, return the fresh row.
function saveRoom(row, fields) {
  const sets = []; const vals = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    sets.push(k + ' = ?');
    vals.push(JSON_COLS.includes(k) ? (v == null ? null : JSON.stringify(v)) : v);
  }
  const merged = { ...row, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined).map(([k, v]) => [k, JSON_COLS.includes(k) && v != null ? JSON.stringify(v) : v])) };
  const q = G.quantities(merged);
  sets.push('quantities = ?'); vals.push(JSON.stringify(q));
  sets.push('updated_at = CURRENT_TIMESTAMP');
  vals.push(row.id);
  db.prepare('UPDATE survey_rooms SET ' + sets.join(', ') + ' WHERE id = ?').run(...vals);
  touchSurvey(row.survey_id);
  return getRoom(row.id, row.user_id);
}

// ── Field sanitising for PATCH ───────────────────────────────────────────────
function cleanOpenings(list, defaultSource) {
  return (Array.isArray(list) ? list : []).slice(0, 30).map((o, i) => ({
    id: clean(o.id, 20) || 'op' + Date.now().toString(36) + i, kind: ['door', 'window', 'opening'].includes(o.kind) ? o.kind : 'opening',
    width_m: numOrNull(o.width_m) || 0, height_m: numOrNull(o.height_m) || 0, count: Math.max(1, Math.min(20, Math.round(G.num(o.count) || 1))),
    wall: G.WALL_LABELS.includes(String(o.wall || '').toUpperCase()) ? String(o.wall).toUpperCase() : null, notes: clean(o.notes, 120) || '', source: ['ai', 'measured', 'user'].includes(o.source) ? o.source : defaultSource,
  })).map((x, i) => G.openingExtras(list[i], x)).filter((o) => o.width_m > 0 && o.height_m > 0);
}
function cleanFeatures(list, defaultSource) {
  return (Array.isArray(list) ? list : []).slice(0, 60).map((f, i) => ({
    id: clean(f.id, 20) || 'ft' + Date.now().toString(36) + i, item: clean(f.item, 80) || '', count: Math.max(0, Math.min(999, Math.round(G.num(f.count)))), notes: clean(f.notes, 160) || '', source: ['ai', 'measured', 'user'].includes(f.source) ? f.source : defaultSource,
  })).filter((f) => f.item);
}
function cleanFinishes(v) {
  if (!v || typeof v !== 'object') return null;
  const out = {};
  for (const k of ['floor', 'walls', 'ceiling', 'woodwork']) {
    const f = v[k];
    if (f && typeof f === 'object' && (f.type || f.condition || f.notes)) out[k] = { type: clean(f.type, 80) || '', condition: ['good', 'fair', 'poor'].includes(f.condition) ? f.condition : '', notes: clean(f.notes, 160) || '' };
  }
  return Object.keys(out).length ? { ...out, source: v.source === 'ai' ? 'ai' : 'user' } : null;
}
function cleanWalls(list) {
  return (Array.isArray(list) ? list : []).slice(0, 24).map((w, i) => ({ label: clean(w.label, 4) || G.WALL_LABELS[i] || String(i + 1), length_m: numOrNull(w.length_m) || 0, height_m: numOrNull(w.height_m) })).filter((w) => w.length_m > 0);
}
const strArray = (v, n, len) => (Array.isArray(v) ? v.map((s) => clean(s, len)).filter(Boolean).slice(0, n) : undefined);

function roomFieldsFrom(b, userId) {
  const f = {};
  if ('name' in b) f.name = clean(b.name, 80) || 'Room';
  if ('room_type' in b) f.room_type = clean(b.room_type, 60);
  if ('floor_level' in b) f.floor_level = clean(b.floor_level, 40);
  if ('shape' in b) f.shape = ['rectangular', 'l_shape', 'custom'].includes(b.shape) ? b.shape : 'rectangular';
  for (const k of ['length_m', 'width_m', 'height_m', 'notch_length_m', 'notch_width_m', 'floor_area_override_m2']) if (k in b) f[k] = numOrNull(b[k]);
  if ('dims_source' in b) f.dims_source = ['measured', 'stated', 'estimated', 'unknown'].includes(b.dims_source) ? b.dims_source : 'stated';
  if ('walls' in b) f.walls = cleanWalls(b.walls);
  if ('openings' in b) f.openings = cleanOpenings(b.openings, 'user');
  if ('features' in b) f.features = cleanFeatures(b.features, 'user');
  if ('finishes' in b) f.finishes = cleanFinishes(b.finishes);
  if ('hazards' in b) f.hazards = strArray(b.hazards, 12, 160) || [];
  if ('assumptions' in b) f.assumptions = strArray(b.assumptions, 12, 240) || [];
  if ('condition_notes' in b) f.condition_notes = clean(b.condition_notes, 2000);
  if ('work_wanted' in b) f.work_wanted = clean(b.work_wanted, 1000);
  if ('sort_order' in b) f.sort_order = Math.max(0, Math.round(G.num(b.sort_order)));
  if ('estimate_id' in b) {
    const id = b.estimate_id ? String(b.estimate_id) : null;
    f.estimate_id = id && db.prepare('SELECT id FROM quotes WHERE id = ? AND user_id = ?').get(id, userId) ? id : null;
  }
  return f;
}

// ── Surveys ──────────────────────────────────────────────────────────────────
router.get('/', (req, res) => {
  try {
    const rows = db.prepare("SELECT * FROM room_surveys WHERE user_id = ? AND status != 'archived' ORDER BY updated_at DESC LIMIT 300").all(req.user.id);
    const out = rows.map((s) => {
      const token = linkFor(s.id);
      const rooms = surveyRooms(s.id).map((r) => { const q = G.parseJson(r.quantities, null) || G.quantities(r); const n = db.prepare('SELECT COUNT(*) AS c FROM survey_photos WHERE room_id = ?').get(r.id).c; return { quantities: q, status: statusOf(r, q), photo_count: n, name: r.name }; });
      const cover = db.prepare('SELECT * FROM survey_photos WHERE survey_id = ? ORDER BY created_at ASC LIMIT 1').get(s.id);
      return { ...s, totals: surveyTotals(rooms), room_names: rooms.map((r) => r.name).slice(0, 6), cover_thumb: cover ? photoOut(cover, token).thumb_url : null };
    });
    res.json({ surveys: out });
  } catch (err) { console.error('[Surveys] list error:', err); res.status(500).json({ error: 'Could not load your surveys.' }); }
});

router.post('/', (req, res) => {
  try {
    const b = req.body || {};
    const id = uuidv4();
    let projectId = null;
    if (b.project_id && db.prepare('SELECT id FROM projects WHERE id = ? AND user_id = ?').get(String(b.project_id), req.user.id)) projectId = String(b.project_id);
    const title = clean(b.title, 120) || clean(b.address, 120) || 'Survey ' + new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    db.prepare('INSERT INTO room_surveys (id, user_id, title, address, customer_name, customer_email, project_id, notes, brief, visualise) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, req.user.id, title, clean(b.address, 200), clean(b.customer_name, 120), clean(b.customer_email, 200), projectId, clean(b.notes, 2000), clean(b.brief, 2000), b.visualise ? 1 : 0);
    res.status(201).json({ id, ...getSurvey(id, req.user.id) });
  } catch (err) { console.error('[Surveys] create error:', err); res.status(500).json({ error: 'Could not start the survey.' }); }
});

router.get('/:id', (req, res) => {
  try {
    const s = getSurvey(req.params.id, req.user.id);
    if (!s) return res.status(404).json({ error: 'Survey not found.' });
    const token = linkFor(s.id);
    const rows = surveyRooms(s.id);
    const rooms = rows.map((r) => roomOut(r, roomPhotos(r.id), token));
    res.json({ survey: s, rooms, totals: surveyTotals(rooms), estimate: estimateOf(s, req.user.id), photo_token: token, floorplans: floorPlans(rows) });
  } catch (err) { console.error('[Surveys] get error:', err); res.status(500).json({ error: 'Could not open that survey.' }); }
});

router.patch('/:id', (req, res) => {
  try {
    const s = getSurvey(req.params.id, req.user.id);
    if (!s) return res.status(404).json({ error: 'Survey not found.' });
    const b = req.body || {};
    const sets = []; const vals = [];
    const put = (k, v) => { sets.push(k + ' = ?'); vals.push(v); };
    if ('title' in b) put('title', clean(b.title, 120) || s.title);
    if ('address' in b) put('address', clean(b.address, 200));
    if ('customer_name' in b) put('customer_name', clean(b.customer_name, 120));
    if ('customer_email' in b) put('customer_email', clean(b.customer_email, 200));
    if ('notes' in b) put('notes', clean(b.notes, 2000));
    if ('brief' in b) put('brief', clean(b.brief, 2000));
    if ('visualise' in b) put('visualise', b.visualise ? 1 : 0);
    if ('estimate_id' in b) put('estimate_id', b.estimate_id && db.prepare('SELECT id FROM quotes WHERE id = ? AND user_id = ?').get(String(b.estimate_id), req.user.id) ? String(b.estimate_id) : null);
    if ('status' in b && ['open', 'complete', 'archived'].includes(b.status)) put('status', b.status);
    if ('project_id' in b) put('project_id', b.project_id && db.prepare('SELECT id FROM projects WHERE id = ? AND user_id = ?').get(String(b.project_id), req.user.id) ? String(b.project_id) : null);
    if (sets.length) { put('updated_at', new Date().toISOString().replace('T', ' ').slice(0, 19)); vals.push(s.id); db.prepare('UPDATE room_surveys SET ' + sets.join(', ') + ' WHERE id = ?').run(...vals); }
    res.json({ survey: getSurvey(s.id, req.user.id) });
  } catch (err) { console.error('[Surveys] patch error:', err); res.status(500).json({ error: 'Could not save the survey.' }); }
});

function deletePhotoFiles(photos) { for (const p of photos) { for (const f of [p.filename, p.thumb_filename]) if (f) fs.unlink(path.join(photosDir, path.basename(f)), () => {}); } }

router.delete('/:id', (req, res) => {
  try {
    const s = getSurvey(req.params.id, req.user.id);
    if (!s) return res.status(404).json({ error: 'Survey not found.' });
    const photos = db.prepare('SELECT * FROM survey_photos WHERE survey_id = ?').all(s.id);
    db.transaction(() => {
      db.prepare('DELETE FROM survey_photos WHERE survey_id = ?').run(s.id);
      db.prepare('DELETE FROM survey_rooms WHERE survey_id = ?').run(s.id);
      db.prepare('DELETE FROM room_surveys WHERE id = ?').run(s.id);
    })();
    deletePhotoFiles(photos);
    res.json({ ok: true });
  } catch (err) { console.error('[Surveys] delete error:', err); res.status(500).json({ error: 'Could not delete the survey.' }); }
});

// ── Rooms ────────────────────────────────────────────────────────────────────
router.post('/:id/rooms', (req, res) => {
  try {
    const s = getSurvey(req.params.id, req.user.id);
    if (!s) return res.status(404).json({ error: 'Survey not found.' });
    const b = req.body || {};
    const id = uuidv4();
    const count = db.prepare('SELECT COUNT(*) AS c FROM survey_rooms WHERE survey_id = ?').get(s.id).c;
    const f = roomFieldsFrom(b, req.user.id);
    const name = f.name || clean(b.room_type, 60) || 'Room ' + (count + 1);
    db.prepare('INSERT INTO survey_rooms (id, survey_id, user_id, name, room_type, floor_level, shape, length_m, width_m, height_m, dims_source, openings, features, notes, sort_order, quantities) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, s.id, req.user.id, name, f.room_type || null, f.floor_level || null, f.shape || 'rectangular', f.length_m ?? null, f.width_m ?? null, f.height_m ?? null, f.length_m && f.width_m ? (f.dims_source || 'stated') : 'unknown', JSON.stringify(f.openings || []), JSON.stringify(f.features || []), '[]', count, '{}');
    // Whatever else came with it — the work wanted, finishes, walls — goes on
    // with the same write a PATCH would make.
    const { name: n0, room_type: t0, floor_level: fl0, shape: sh0, length_m: l0, width_m: w0, height_m: h0, dims_source: d0, openings: o0, features: f0, ...rest } = f;
    const row = saveRoom(getRoom(id, req.user.id), rest);
    res.status(201).json({ room: roomOut(row, [], linkFor(s.id)) });
  } catch (err) { console.error('[Surveys] room create error:', err); res.status(500).json({ error: 'Could not add the room.' }); }
});

router.get('/rooms/:roomId', (req, res) => {
  try {
    const r = getRoom(req.params.roomId, req.user.id);
    if (!r) return res.status(404).json({ error: 'Room not found.' });
    const s = getSurvey(r.survey_id, req.user.id);
    const token = linkFor(r.survey_id);
    const room = roomOut(r, roomPhotos(r.id), token);
    const brief = G.describeForPricing(r, room.quantities, s);
    let estimate = null;
    if (r.estimate_id) { try { estimate = db.prepare('SELECT id, quote_number, status, grand_total, net_total, currency FROM quotes WHERE id = ? AND user_id = ?').get(r.estimate_id, req.user.id) || null; } catch (e) { estimate = null; } }
    let renders = null;
    try { if (rollout.isEnabledFor(req.user)) renders = require('./maxRoutes')._internals.renderAllowance(req.user); } catch (e) { renders = null; }
    // The rest of the job, for "add another room or price the job".
    const jobRooms = s ? surveyRooms(s.id).map((x) => ({ id: x.id, name: x.name, measured: !!G.quantities(x).complete })) : [];
    res.json({ room, survey: s ? { id: s.id, title: s.title, address: s.address, customer_name: s.customer_name, customer_email: s.customer_email, project_id: s.project_id, brief: s.brief || null, visualise: !!s.visualise } : null, job_rooms: jobRooms, job_estimate: s ? estimateOf(s, req.user.id) : null, pricing_brief: brief, estimate, photo_token: token, max_enabled: rollout.isEnabledFor(req.user), visualiser: !!(renders && renders.enabled), render_allowance: renders });
  } catch (err) { console.error('[Surveys] room get error:', err); res.status(500).json({ error: 'Could not open that room.' }); }
});

router.patch('/rooms/:roomId', (req, res) => {
  try {
    const r = getRoom(req.params.roomId, req.user.id);
    if (!r) return res.status(404).json({ error: 'Room not found.' });
    const b = req.body || {};
    const f = roomFieldsFrom(b, req.user.id);
    // Typing a size marks it stated unless the caller says otherwise.
    if ((f.length_m != null || f.width_m != null || f.height_m != null) && !('dims_source' in f) && r.dims_source !== 'measured') f.dims_source = 'stated';
    // A wall of a scanned room checked with a tape: the scan stays locked and
    // the room is re-read with the taped lengths over it.
    if ('wall_fixes' in b) {
      const capture = G.parseJson(r.capture, null);
      if (!capture) return res.status(400).json({ error: 'Only a LiDAR-scanned room has walls to tape.' });
      const fixes = G.settleWallFixes(capture, b.wall_fixes, r.wall_fixes);
      const fresh = importRoomPlan(capture, { ...r, wall_fixes: fixes });
      Object.assign(f, { wall_fixes: fixes, walls: fresh.walls, floor_area_override_m2: fresh.floor_area_override_m2, length_m: fresh.length_m, width_m: fresh.width_m });
    }
    const row = saveRoom(r, f);
    res.json({ room: roomOut(row, roomPhotos(row.id), linkFor(row.survey_id)) });
  } catch (err) {
    if (err && err.status) return res.status(err.status).json({ error: err.message });
    console.error('[Surveys] room patch error:', err); res.status(500).json({ error: 'Could not save the room.' });
  }
});

router.delete('/rooms/:roomId', (req, res) => {
  try {
    const r = getRoom(req.params.roomId, req.user.id);
    if (!r) return res.status(404).json({ error: 'Room not found.' });
    const photos = roomPhotos(r.id);
    db.transaction(() => { db.prepare('DELETE FROM survey_photos WHERE room_id = ?').run(r.id); db.prepare('DELETE FROM survey_rooms WHERE id = ?').run(r.id); })();
    deletePhotoFiles(photos);
    touchSurvey(r.survey_id);
    res.json({ ok: true });
  } catch (err) { console.error('[Surveys] room delete error:', err); res.status(500).json({ error: 'Could not delete the room.' }); }
});

// ── Photos ───────────────────────────────────────────────────────────────────
function handleUpload(req, res, next) {
  upload.array('photos', 10)(req, res, (err) => {
    if (err) {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'That photo is too big (12 MB max) — try again.' });
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_COUNT') return res.status(400).json({ error: 'Add up to 10 photos at a time.' });
      console.error('[Surveys] upload error:', err);
      return res.status(400).json({ error: 'Could not save the photos.' });
    }
    next();
  });
}

async function makeThumb(file) {
  const sharp = getSharp();
  if (!sharp) return { thumb: null, width: null, height: null };
  try {
    const img = sharp(file.path).rotate();
    const meta = await img.metadata();
    const thumbName = path.basename(file.filename, path.extname(file.filename)) + '-thumb.jpg';
    await img.resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 78 }).toFile(path.join(photosDir, thumbName));
    // The size as the photo is seen, not as the pixels are stored: an iPhone
    // photo's orientation flag can turn it on its side.
    const swapped = [5, 6, 7, 8].includes(Number(meta.orientation));
    return { thumb: thumbName, width: (swapped ? meta.height : meta.width) || null, height: (swapped ? meta.width : meta.height) || null };
  } catch (e) { return { thumb: null, width: null, height: null }; }
}

router.post('/rooms/:roomId/photos', handleUpload, async (req, res) => {
  const files = req.files || [];
  try {
    const r = getRoom(req.params.roomId, req.user.id);
    if (!r) { for (const f of files) fs.unlink(f.path, () => {}); return res.status(404).json({ error: 'Room not found.' }); }
    if (!files.length) return res.status(400).json({ error: 'No photos received — try again.' });
    const have = db.prepare('SELECT COUNT(*) AS c FROM survey_photos WHERE room_id = ?').get(r.id).c;
    if (have + files.length > MAX_PHOTOS_PER_ROOM) { for (const f of files) fs.unlink(f.path, () => {}); return res.status(400).json({ error: 'A room holds up to ' + MAX_PHOTOS_PER_ROOM + ' photos.' }); }
    const kind = UPLOAD_KINDS.includes(req.body && req.body.kind) ? req.body.kind : 'general';
    const caption = clean(req.body && req.body.caption, 300);
    const ins = db.prepare('INSERT INTO survey_photos (id, room_id, survey_id, user_id, filename, thumb_filename, mime, file_size, width, height, kind, caption, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const created = [];
    let order = have;
    for (const f of files) {
      const t = await makeThumb(f);
      const id = uuidv4();
      ins.run(id, r.id, r.survey_id, req.user.id, f.filename, t.thumb, f.mimetype || 'image/jpeg', f.size || 0, t.width, t.height, kind, caption, order++);
      created.push(id);
    }
    touchSurvey(r.survey_id);
    const token = linkFor(r.survey_id);
    res.status(201).json({ photos: roomPhotos(r.id).map((p) => photoOut(p, token)), added: created });
  } catch (err) { console.error('[Surveys] photo save error:', err); res.status(500).json({ error: 'Could not save the photos.' }); }
});

router.patch('/photos/:id', (req, res) => {
  try {
    const p = db.prepare('SELECT * FROM survey_photos WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (!p) return res.status(404).json({ error: 'Photo not found.' });
    const b = req.body || {};
    const sets = []; const vals = [];
    if ('caption' in b) { sets.push('caption = ?'); vals.push(clean(b.caption, 300)); }
    if ('kind' in b && UPLOAD_KINDS.includes(b.kind) && p.kind !== 'render') { sets.push('kind = ?'); vals.push(b.kind); }
    if ('sort_order' in b) { sets.push('sort_order = ?'); vals.push(Math.max(0, Math.round(G.num(b.sort_order)))); }
    if (sets.length) { vals.push(p.id); db.prepare('UPDATE survey_photos SET ' + sets.join(', ') + ' WHERE id = ?').run(...vals); }
    res.json({ photo: photoOut(db.prepare('SELECT * FROM survey_photos WHERE id = ?').get(p.id), linkFor(p.survey_id)) });
  } catch (err) { console.error('[Surveys] photo patch error:', err); res.status(500).json({ error: 'Could not update the photo.' }); }
});

router.delete('/photos/:id', (req, res) => {
  try {
    const p = db.prepare('SELECT * FROM survey_photos WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (!p) return res.status(404).json({ error: 'Photo not found.' });
    db.prepare('DELETE FROM survey_photos WHERE id = ?').run(p.id);
    deletePhotoFiles([p]);
    touchSurvey(p.survey_id);
    res.json({ ok: true });
  } catch (err) { console.error('[Surveys] photo delete error:', err); res.status(500).json({ error: 'Could not delete the photo.' }); }
});

// ── Notes (typed or dictated) ────────────────────────────────────────────────
router.post('/rooms/:roomId/notes', (req, res) => {
  try {
    const r = getRoom(req.params.roomId, req.user.id);
    if (!r) return res.status(404).json({ error: 'Room not found.' });
    const text = clean(req.body && req.body.text, 1500);
    if (!text) return res.status(400).json({ error: 'Nothing to note.' });
    const notes = G.parseJson(r.notes, []) || [];
    notes.push({ id: 'n' + Date.now().toString(36), text, at: new Date().toISOString(), source: req.body.source === 'voice' ? 'voice' : 'typed' });
    const row = saveRoom(r, { notes: notes.slice(-60) });
    res.status(201).json({ notes: G.parseJson(row.notes, []) });
  } catch (err) { console.error('[Surveys] note error:', err); res.status(500).json({ error: 'Could not save the note.' }); }
});
router.delete('/rooms/:roomId/notes/:noteId', (req, res) => {
  try {
    const r = getRoom(req.params.roomId, req.user.id);
    if (!r) return res.status(404).json({ error: 'Room not found.' });
    const notes = (G.parseJson(r.notes, []) || []).filter((n) => n.id !== req.params.noteId);
    const row = saveRoom(r, { notes });
    res.json({ notes: G.parseJson(row.notes, []) });
  } catch (err) { res.status(500).json({ error: 'Could not delete the note.' }); }
});

// ── AI: survey the room from its photos ──────────────────────────────────────
function fairUse(req, res, next) { try { return require('./maxRoutes')._internals.fairUse(req, res, next); } catch (e) { return next(); } }

router.post('/rooms/:roomId/analyse', rollout.requireMax, fairUse, async (req, res) => {
  try {
    const r = getRoom(req.params.roomId, req.user.id);
    if (!r) return res.status(404).json({ error: 'Room not found.' });
    const s = getSurvey(r.survey_id, req.user.id);
    const photoRows = roomPhotos(r.id);
    const photos = photoRows.map((p) => { const fp = path.join(photosDir, path.basename(p.filename)); return fs.existsSync(fp) ? { id: p.id, buffer: fs.readFileSync(fp), mime: p.mime || 'image/jpeg', kind: p.kind, caption: p.caption } : null; }).filter(Boolean).slice(0, 12);
    if (!photos.length) return res.status(400).json({ error: 'Add a few photos of the room first — two from opposite corners works best.' });
    // Anything the builder typed on the request lands first, so the model sees it.
    const pre = roomFieldsFrom(req.body || {}, req.user.id);
    const base = Object.keys(pre).length ? saveRoom(r, pre) : r;
    const vision = require('./surveyVision');
    const ai = await vision.analyseRoom({ user: req.user, room: base, survey: s, photos });
    const fields = vision.mergeAnalysis(base, ai);
    fields.analysed_at = new Date().toISOString().replace('T', ' ').slice(0, 19);
    const row = saveRoom(base, fields);
    // What each photo shows, back onto the photo rows.
    const upd = db.prepare('UPDATE survey_photos SET ai_notes = ?, kind = CASE WHEN kind = ? THEN ? ELSE kind END WHERE id = ?');
    for (const pn of ai.photo_notes) { const p = photos[pn.photo - 1]; if (p) upd.run(pn.shows, 'general', pn.kind || 'general', p.id); }
    try { require('./activityRoutes').logActivity({ event_type: 'survey_analysed', title: 'Room surveyed by AI: ' + (row.name || 'Room'), detail: JSON.stringify({ room_id: row.id, survey_id: row.survey_id, photos: photos.length, confidence: ai.confidence }), user_id: req.user.id, user_name: req.user.full_name, user_email: req.user.email }); } catch (e) { /* audit only */ }
    res.json({ room: roomOut(row, roomPhotos(row.id), linkFor(row.survey_id)), analysis: { confidence: ai.confidence, summary: ai.summary } });
  } catch (err) {
    if (err && err.status) return res.status(err.status).json({ error: err.message });
    console.error('[Surveys] analyse error:', err);
    res.status(500).json({ error: 'Could not survey the room just now.' });
  }
});

// ── AI: the finished room, painted onto one of its photos ───────────────────
// POST /rooms/:roomId/render { photo_id, instructions? } → a new photo of kind
// 'render' (kept with the room like any other), the allowance left, and the
// prompt it was painted from. Counts against the monthly render allowance.
function renderAllowanceGate(req, res, next) {
  try {
    if (!req.user || req.user.role === 'admin') return next();
    const a = require('./maxRoutes')._internals.renderAllowance(req.user);
    if (!a.enabled) return res.status(403).json({ error: 'Showing the finished room is part of MAX + Visualiser. Upgrade your plan to switch it on.', code: 'VISUALISER_REQUIRED' });
    if (a.monthly <= 0) return res.status(403).json({ error: 'Finished-room renders are not included on this account.', code: 'RENDERS_OFF' });
    if (a.remaining <= 0) return res.status(429).json({ error: 'You have used this month\'s ' + a.monthly + ' finished-room renders. More next month — or ask us to raise it.', code: 'RENDER_ALLOWANCE' });
    next();
  } catch (e) { next(); }
}

// The photo as the image service should see it: upright, and cropped (cover,
// centred) to the size the render will come back at. Without sharp, the file
// as stored.
async function renderInput(fp, source, sharp) {
  const raw = fs.readFileSync(fp);
  const fallback = { buffer: raw, mime: source.mime || 'image/jpeg', width: source.width, height: source.height };
  if (!sharp) return fallback;
  try {
    const IR = require('./imageRender');
    const meta = await sharp(raw).metadata();
    const swapped = [5, 6, 7, 8].includes(Number(meta.orientation));
    const w = swapped ? meta.height : meta.width; const h = swapped ? meta.width : meta.height;
    const size = IR.sizeFor(w, h);
    const m = /^(\d+)x(\d+)$/.exec(size);
    if (!m) { const buffer = await sharp(raw).rotate().jpeg({ quality: 92 }).toBuffer(); return { buffer, mime: 'image/jpeg', width: w, height: h }; }
    const tw = Number(m[1]); const th = Number(m[2]);
    const buffer = await sharp(raw).rotate().resize(tw, th, { fit: 'cover', position: 'centre' }).jpeg({ quality: 92 }).toBuffer();
    return { buffer, mime: 'image/jpeg', width: tw, height: th };
  } catch (e) { return fallback; }
}

// The render itself, shared by the JSON and the streaming forms of the route.
// progress(evt) gets { type: 'partial', b64, index } as rough passes arrive.
async function performRender(req, progress) {
  const r = getRoom(req.params.roomId, req.user.id);
  if (!r) throw Object.assign(new Error('Room not found.'), { status: 404 });
  const IR = require('./imageRender');
  if (!IR.isConfigured()) throw Object.assign(new Error('Finished-room renders are not switched on for this portal yet.'), { status: 503, code: 'RENDERS_UNAVAILABLE' });
  // The room's own work, or else the job's description of what needs done.
  const asked = clean(req.body && req.body.work_wanted, 1000);
  let jobBrief = '';
  try { const s = db.prepare('SELECT brief FROM room_surveys WHERE id = ?').get(r.survey_id); jobBrief = (s && s.brief) || ''; } catch (e) { jobBrief = ''; }
  // Not the job's description when it is about other rooms: a kitchen photo
  // must not get the living room's wallpaper painted in.
  const cover = G.briefCoverage(jobBrief, r);
  const scope = asked || r.work_wanted || (cover.covers === 'other' ? '' : clean(jobBrief, 1000));
  if (!scope) throw Object.assign(new Error(cover.covers === 'other' ? 'The job\'s description is about ' + cover.named + '. Say what\'s being done in this room first (the Work step) — that is what gets painted in.' : 'Say what work is wanted in this room first — that is what gets painted in.'), { status: 400 });
  if (asked && asked !== r.work_wanted) saveRoom(r, { work_wanted: asked });
  const extra = clean(req.body && req.body.instructions, 400) || '';
  const photoId = req.body && req.body.photo_id ? String(req.body.photo_id) : null;
  const all = roomPhotos(r.id);
  const source = photoId ? all.find((p) => p.id === photoId) : all.find((p) => p.kind !== 'render');
  if (!source) throw Object.assign(new Error('Add a photo of the room first, then render the finished room from it.'), { status: 400 });
  if (source.kind === 'render') throw Object.assign(new Error('Render from one of the real photos, not from another render.'), { status: 400 });
  const fp = path.join(photosDir, path.basename(source.filename));
  if (!fs.existsSync(fp)) throw Object.assign(new Error('That photo file is missing.'), { status: 404 });
  // What the room is now goes in the brief so the model knows what the work
  // replaces: the finishes and defects the survey recorded.
  const fin = G.parseJson(r.finishes, null);
  const finishes = fin && typeof fin === 'object' ? ['floor', 'walls', 'ceiling', 'woodwork'].map((k) => (fin[k] && (fin[k].type || fin[k].condition) ? { part: k, type: fin[k].type || '', condition: fin[k].condition || '' } : null)).filter(Boolean) : [];
  const prompt = IR.promptFor({ scope, extra, roomName: r.room_type || r.name, wholeJob: !asked && !r.work_wanted, current: { finishes, hazards: G.parseJson(r.hazards, []) || [], condition: r.condition_notes || '' } });
  const sharp = getSharp();
  // Each rough pass goes to the viewer small (it is only on screen for seconds).
  const onPartial = progress ? async (buf, index) => {
    try {
      const small = sharp ? await sharp(buf).resize({ width: 720, withoutEnlargement: true }).jpeg({ quality: 72 }).toBuffer() : buf;
      progress({ type: 'partial', index, b64: 'data:image/jpeg;base64,' + small.toString('base64') });
    } catch (e) { /* a preview is a nicety */ }
  } : null;
  // What the image service gets: the photo the right way up (an iPhone photo
  // carries an orientation flag that browsers honour and the service does
  // not — sent raw, the render came back on its side), cropped to the exact
  // frame the render will have. The before/after then lines up to the pixel:
  // the browser's own centre crop of the photo into the render's frame is the
  // same crop the service was given.
  const out = await IR.renderRoom({ ...(await renderInput(fp, source, sharp)), prompt, onPartial });
  // Keep it as a JPEG beside the photos, with a thumbnail like any upload.
  const id = uuidv4();
  const filename = id + '.jpg';
  const target = path.join(photosDir, filename);
  let width = null; let height = null;
  if (sharp) {
    const img = sharp(out.buffer);
    const meta = await img.metadata(); width = meta.width || null; height = meta.height || null;
    await img.jpeg({ quality: 88 }).toFile(target);
  } else fs.writeFileSync(target, out.buffer);
  const t = await makeThumb({ path: target, filename });
  const order = all.length;
  const caption = 'Finished room' + (extra ? ' — ' + extra : '') + (source.caption ? ' (from: ' + source.caption + ')' : '');
  db.prepare('INSERT INTO survey_photos (id, room_id, survey_id, user_id, filename, thumb_filename, mime, file_size, width, height, kind, caption, sort_order, render_of, render_prompt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, r.id, r.survey_id, req.user.id, filename, t.thumb, 'image/jpeg', fs.statSync(target).size, width || t.width, height || t.height, 'render', caption.slice(0, 300), order, source.id, prompt.slice(0, 2000));
  touchSurvey(r.survey_id);
  try {
    db.prepare('INSERT INTO usage_log (id, user_id, action, detail, model_used, tokens_in, tokens_out, cost_estimate) VALUES (?, ?, ?, ?, ?, 0, 0, ?)')
      .run(uuidv4(), req.user.id, 'render', JSON.stringify({ room_id: r.id, photo_id: source.id, quality: out.quality }), out.model, out.cost_usd || 0);
  } catch (e) { /* metering only */ }
  try { require('./activityRoutes').logActivity({ event_type: 'survey_rendered', title: 'Finished-room render: ' + (r.name || 'Room'), detail: JSON.stringify({ room_id: r.id, survey_id: r.survey_id, photo_id: source.id, render_id: id }), user_id: req.user.id, user_name: req.user.full_name, user_email: req.user.email }); } catch (e) { /* audit only */ }
  const token = linkFor(r.survey_id);
  let allowance = null;
  try { allowance = require('./maxRoutes')._internals.renderAllowance(req.user); } catch (e) { allowance = null; }
  return { photo: photoOut(db.prepare('SELECT * FROM survey_photos WHERE id = ?').get(id), token), photos: roomPhotos(r.id).map((p) => photoOut(p, token)), allowance };
}

// JSON by default. With `Accept: text/event-stream` the same call streams:
//   { type: 'progress', pct, note }   every couple of seconds, an estimate
//   { type: 'partial', index, b64 }   a rough pass of the picture, as a data URL
//   { type: 'done', photo, photos, allowance } | { type: 'error', error, status }
router.post('/rooms/:roomId/render', rollout.requireMax, renderAllowanceGate, async (req, res) => {
  const wantsStream = /text\/event-stream/.test(String(req.headers.accept || ''));
  if (!wantsStream) {
    try { res.status(201).json(await performRender(req, null)); }
    catch (err) {
      if (err && (err.status || err.name === 'RenderError')) return res.status(err.status || 502).json({ error: err.message, code: err.code });
      console.error('[Surveys] render error:', err);
      res.status(500).json({ error: 'Could not render the room just now.' });
    }
    return;
  }
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  const emit = (evt) => { if (!res.writableEnded) res.write('data: ' + JSON.stringify(evt) + '\n\n'); };
  // A render takes 20–40 s. Until the first rough pass arrives there is nothing
  // to show but time passing, so the estimate climbs and never quite arrives.
  const started = Date.now();
  const notes = ['Reading the photo…', 'Working out what stays and what goes…', 'Painting the new finishes in…', 'Placing the fittings…', 'Matching the light and the shadows…', 'Finishing the detail…'];
  let pct = 0;
  const ticker = setInterval(() => {
    const t = (Date.now() - started) / 1000;
    pct = Math.max(pct, Math.min(88, Math.round(100 * (1 - Math.exp(-t / 22)))));
    emit({ type: 'progress', pct, note: notes[Math.min(notes.length - 1, Math.floor(t / 7))] });
  }, 1500);
  try {
    const result = await performRender(req, (evt) => {
      if (evt.type === 'partial') { pct = Math.max(pct, 40 + evt.index * 28); emit({ ...evt, pct }); }
    });
    clearInterval(ticker);
    emit({ type: 'done', pct: 100, ...result });
  } catch (err) {
    clearInterval(ticker);
    if (!(err && (err.status || err.name === 'RenderError'))) console.error('[Surveys] render error:', err);
    emit({ type: 'error', error: err && err.message ? err.message : 'Could not render the room just now.', status: (err && err.status) || 500 });
  }
  res.end();
});

// ── AI: price the room through MAX's small-job pricer ────────────────────────
router.post('/rooms/:roomId/price', rollout.requireMax, fairUse, async (req, res) => {
  try {
    const r0 = getRoom(req.params.roomId, req.user.id);
    if (!r0) return res.status(404).json({ error: 'Room not found.' });
    const work = clean(req.body && req.body.work_wanted, 1000) || r0.work_wanted;
    if (!work) return res.status(400).json({ error: 'Say what work you want priced in this room — e.g. "full redecoration, skim and two coats".' });
    const r = work !== r0.work_wanted ? saveRoom(r0, { work_wanted: work }) : r0;
    const engine = require('./maxEngine');
    const MI = require('./maxRoutes')._internals;
    const api = engine.makeApi({ baseUrl: MI.loopbackBase(req), headers: MI.forwardedHeaders(req) });
    const tool = engine.TOOL_INDEX.price_small_job;
    const ctx = { user: req.user, context: { path: '/surveys/' + r.survey_id + '/rooms/' + r.id }, audit: { ip: req.ip || null, userAgent: String(req.headers['user-agent'] || '').slice(0, 300) } };
    const out = await tool.run({ room_id: r.id, description: clean(req.body && req.body.extra, 600) || '' }, api, ctx);
    if (out.result && out.result.error) return res.status(400).json({ error: out.result.error });
    if (out.result && !out.result.over_limit) {
      try { require('./activityRoutes').logActivity({ event_type: 'max_action', title: out.summary || 'Priced a surveyed room', detail: JSON.stringify({ tool: 'price_small_job', room_id: r.id, estimate_id: out.result.estimate_id }), user_id: req.user.id, user_name: req.user.full_name, user_email: req.user.email }); } catch (e) { /* audit only */ }
    }
    const fresh = getRoom(r.id, req.user.id);
    res.json({ result: out.result, cards: out.cards || [], path: out.path || null, room: roomOut(fresh, roomPhotos(fresh.id), linkFor(fresh.survey_id)) });
  } catch (err) {
    console.error('[Surveys] price error:', err);
    res.status(500).json({ error: err && err.message ? err.message : 'Could not price the room just now.' });
  }
});

// ── AI: price the whole job — the brief and every measured room ──────────────
// What the New job flow calls when the builder skips the plans, and the job
// page's "Price with MAX". The estimate is linked to the job.
router.post('/:id/price', fairUse, async (req, res) => {
  try {
    const s0 = getSurvey(req.params.id, req.user.id);
    if (!s0) return res.status(404).json({ error: 'Survey not found.' });
    const brief = clean(req.body && req.body.brief, 2000);
    if (brief && brief !== s0.brief) db.prepare('UPDATE room_surveys SET brief = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(brief, s0.id);
    const s = getSurvey(s0.id, req.user.id);
    if (!s.brief && !surveyRooms(s.id).some((r) => r.work_wanted)) return res.status(400).json({ error: 'Say what needs done first — e.g. "strip and re-tile the bathroom, new suite, two coats throughout".' });
    const engine = require('./maxEngine');
    const MI = require('./maxRoutes')._internals;
    const api = engine.makeApi({ baseUrl: MI.loopbackBase(req), headers: MI.forwardedHeaders(req) });
    const tool = engine.TOOL_INDEX.price_small_job;
    const ctx = { user: req.user, context: { path: '/surveys/' + s.id }, audit: { ip: req.ip || null, userAgent: String(req.headers['user-agent'] || '').slice(0, 300) } };
    const out = await tool.run({ survey_id: s.id, description: clean(req.body && req.body.extra, 600) || '' }, api, ctx);
    if (out.result && out.result.error) return res.status(400).json({ error: out.result.error });
    if (out.result && !out.result.over_limit) {
      try { require('./activityRoutes').logActivity({ event_type: 'max_action', title: out.summary || 'Priced a job', detail: JSON.stringify({ tool: 'price_small_job', survey_id: s.id, estimate_id: out.result.estimate_id }), user_id: req.user.id, user_name: req.user.full_name, user_email: req.user.email }); } catch (e) { /* audit only */ }
    }
    const fresh = getSurvey(s.id, req.user.id);
    res.json({ result: out.result, cards: out.cards || [], path: out.path || null, survey: fresh, estimate: estimateOf(fresh, req.user.id) });
  } catch (err) {
    console.error('[Surveys] job price error:', err);
    res.status(500).json({ error: err && err.message ? err.message : 'Could not price the job just now.' });
  }
});

// ── LiDAR: an Apple RoomPlan capture → measured walls and openings ───────────
function importRoomPlan(raw, room) {
  if (!raw || typeof raw !== 'object') throw Object.assign(new Error("Couldn't read that file — export the scan as RoomPlan JSON and try again."), { status: 400 });
  const pick = (names) => { for (const n of names) { const v = raw[n] || (raw.capturedRoom && raw.capturedRoom[n]) || (raw.room && raw.room[n]); if (Array.isArray(v)) return v; } return []; };
  const dimsOf = (x) => { const d = x && (x.dimensions || x.dimension || x.size); if (Array.isArray(d) && d.length >= 2) return d.map(G.num); if (d && typeof d === 'object') return [G.num(d.x ?? d.width), G.num(d.y ?? d.height), G.num(d.z ?? d.depth)]; return null; };
  const wallDims = pick(['walls']).map(dimsOf).filter(Boolean);
  if (!wallDims.length) throw Object.assign(new Error('No walls found in that file — it needs to be a RoomPlan JSON export.'), { status: 400 });
  // The squared-up plan (longest wall along the top, walls lettered clockwise
  // from it) is the one source for the wall list, the openings' wall letters
  // and what the sketch, the 3D view and the report draw.
  // Any wall the builder has taped since is applied over the scan (room.wall_fixes).
  let walls = []; let floorArea = 0; let height = 0; let bounds = null; let plan = null;
  try {
    plan = G.planFromCapture(raw, room.name || 'Room', { fixes: room.wall_fixes });
    if (plan && plan.walls.length) {
      walls = plan.walls.map((w) => ({ label: w.label, length_m: w.length_m, height_m: w.height_m, ...(w.area_m2 ? { area_m2: w.area_m2, sloped: !!w.sloped } : {}), ...(w.taped ? { taped: true } : {}) }));
      floorArea = plan.floor_m2; height = plan.height_m;
      bounds = { w: plan.bounds.w, h: plan.bounds.h };
    } else plan = null;
  } catch (e) { walls = []; plan = null; }
  if (!walls.length) {
    // Dimensions only (no transforms): lengths and a rectangular assumption.
    walls = wallDims.filter((w) => w[0] > 0.1).map((w, i) => ({ label: G.WALL_LABELS[i] || String(i + 1), length_m: Math.round(w[0] * 100) / 100, height_m: Math.round((w[1] || 2.4) * 100) / 100 }));
    height = Math.max(...wallDims.map((w) => w[1] || 0), 0) || 2.4;
    const widths = walls.map((w) => w.length_m).sort((a, b) => b - a);
    const per = widths.reduce((s, x) => s + x, 0);
    const L = widths[0] || 0; const W = per / 2 - L > 0.1 ? per / 2 - L : (widths[1] || L);
    floorArea = L * W; bounds = { w: L, h: W };
  }
  // Doors and windows on the walls the scanner saw them in (the plan matched
  // each to its nearest wall); any it could not place are kept without a wall.
  // A glazed door the scanner read as a window, and a pair of doors, come in
  // as the doors they are (floorPlanGeometry reads them), keeping which of
  // the scan's openings each one is so a correction can be drawn over it.
  const openings = [];
  const push = (kind, w, h, wall, o) => openings.push(G.openingExtras(o, { id: 'op' + (openings.length + 1), kind, width_m: Math.round(w * 100) / 100, height_m: Math.round(h * 100) / 100, count: 1, wall: wall || null, notes: '', source: 'measured' }));
  if (plan) plan.walls.forEach((w) => (w.openings || []).forEach((o) => push(o.kind, o.width_m, o.height_m, w.label, o)));
  const placed = new Set(openings.flatMap((o) => String(o.ref || '').split('+')).filter(Boolean));
  for (const [kind, key] of [['door', 'doors'], ['window', 'windows'], ['opening', 'openings']]) {
    pick([key]).forEach((x, i) => {
      const d = dimsOf(x);
      if (d && !placed.has(key[0] + i)) push(kind, d[0], d[1], null);
    });
  }
  // What the scanner saw in the room: the kitchen units as runs, the bath,
  // the stairs with their sizes (surveyGeometry.fittingsOf); a capture with
  // no positions is only counted.
  const features = [];
  const fit = plan ? G.fittingsOf(plan, room) : null;
  const seen = (item, count, notes) => features.push({ id: 'ft-m' + features.length, item, count, notes: (notes ? notes + ' — ' : '') + 'seen by the scanner', source: 'measured' });
  if (fit) {
    const k = fit.kitchen;
    if (k && k.base_units) seen('Kitchen base unit', k.base_units, 'about ' + k.base_run_m.toFixed(1) + ' m run with the appliances');
    if (k && k.wall_units) seen('Kitchen wall unit', k.wall_units, k.wall_run_m.toFixed(1) + ' m run');
    if (k && k.tall_units) seen('Tall unit', k.tall_units, k.tall_run_m.toFixed(1) + ' m');
    for (const it of fit.items) seen(it.item, it.count, it.sizes.join('; ').slice(0, 110));
    for (const f of fit.furniture) seen(f.item, f.count, '');
  } else {
    const counts = {};
    for (const o of pick(['objects'])) { const cat = String((o && (o.category || o.type || o.label)) || '').replace(/([A-Z])/g, ' $1').trim().toLowerCase() || 'object'; counts[cat] = (counts[cat] || 0) + 1; }
    for (const [item, count] of Object.entries(counts)) seen(item, count, '');
  }
  const notes = [];
  if (plan && plan.floor_source === 'scanner') notes.push('The walls left a gap, so the floor area is the scanner\'s own floor reading.');
  if (plan && plan.walls.some((w) => w.sloped)) notes.push('Walls under a sloped ceiling are measured at their real area.');
  return {
    shape: 'custom', walls, floor_area_override_m2: Math.round(floorArea * 100) / 100, height_m: Math.round(height * 100) / 100,
    length_m: bounds ? Math.round(bounds.w * 100) / 100 : null, width_m: bounds ? Math.round(bounds.h * 100) / 100 : null,
    dims_source: 'measured', openings, features, capture: raw,
    // What the scanner called the room (iOS 17), for a room with no type yet.
    suggested_type: plan && plan.section ? G.SECTION_TYPES[plan.section] || null : null,
    assumptions: ['Measured by LiDAR scan (' + walls.length + ' walls' + (plan && plan.interior && plan.interior.length ? ', ' + plan.interior.length + ' more the scanner saw inside the room and left out of the outline' : '') + (plan ? ', doors and windows placed on the walls the scanner saw them in' : '') + ').' + (notes.length ? ' ' + notes.join(' ') : '')],
  };
}

router.post('/rooms/:roomId/roomplan', (req, res) => {
  uploadJson.single('file')(req, res, (err) => {
    if (err) return res.status(400).json({ error: 'Could not read that file.' });
    try {
      const r = getRoom(req.params.roomId, req.user.id);
      if (!r) return res.status(404).json({ error: 'Room not found.' });
      let raw = null;
      if (req.file) { try { raw = JSON.parse(req.file.buffer.toString('utf8')); } catch (e) { raw = null; } }
      else if (req.body && typeof req.body.json === 'object') raw = req.body.json;
      else if (req.body && typeof req.body.json === 'string') { try { raw = JSON.parse(req.body.json); } catch (e) { raw = null; } }
      // A new scan starts clean: walls taped against the old one don't apply.
      const fields = importRoomPlan(raw, { ...r, wall_fixes: null });
      // Keep the builder's own features alongside what the scanner saw.
      const own = (G.parseJson(r.features, []) || []).filter((f) => f.source === 'user' || f.source === 'ai');
      fields.features = [...own, ...fields.features];
      fields.wall_fixes = null;
      // Rooms scanned one after another in one go (the whole floor) share a
      // group, so they can be laid out together; a room scanned on its own
      // leaves any group it was in.
      const group = String((req.body && req.body.scan_group) || '').trim();
      fields.scan_group = /^[\w-]{6,64}$/.test(group) ? group : null;
      // A room joined onto a floor by hand keeps its place when it is scanned
      // again on its own: where it sits is kept against its own plan, which a
      // fresh scan of the same room draws the same way round.
      if (!fields.scan_group && r.scan_group && G.placementOf(r.plan_place)) fields.scan_group = r.scan_group;
      else fields.plan_place = null;
      if (!r.room_type && fields.suggested_type) fields.room_type = fields.suggested_type;
      delete fields.suggested_type;
      const row = saveRoom(r, fields);
      res.json({ room: roomOut(row, roomPhotos(row.id), linkFor(row.survey_id)) });
    } catch (e) {
      if (e && e.status) return res.status(e.status).json({ error: e.message });
      console.error('[Surveys] roomplan error:', e);
      res.status(500).json({ error: 'Could not read the scan.' });
    }
  });
});

// ── Whole floors ─────────────────────────────────────────────────────────────
// Rooms scanned one after another in one go share a scan_group: their scans
// share the phone's frame, so they are laid out on one plan where they really
// are. Only groups of two or more rooms make a floor.
function groupsOf(rows) {
  const groups = new Map();
  for (const r of rows) if (r.scan_group && r.capture) { if (!groups.has(r.scan_group)) groups.set(r.scan_group, []); groups.get(r.scan_group).push(r); }
  for (const [k, list] of groups) if (list.length < 2) groups.delete(k);
  return groups;
}
// A floor joined by hand (its rooms carry plan_place) is drawn from each
// room's own plan put in its place; one scanned in one go from the shared scan.
function isJoined(list) { return list.some((r) => G.placementOf(r.plan_place)); }
function floorPlans(rows) {
  const out = [];
  for (const [group, list] of groupsOf(rows)) {
    try {
      const joined = isJoined(list);
      const fp = joined
        ? G.placedFloorPlan(list.map((r) => ({ id: r.id, name: r.name, plan: G.planOfRoom(r), placement: G.placementOf(r.plan_place) })))
        : G.floorPlanOf(list);
      if (fp) out.push({ group, floor_level: list[0].floor_level || null, joined, ...fp });
    } catch (e) { /* that floor is left off; each room still has its own plan */ }
  }
  return out;
}

// ── Exports ──────────────────────────────────────────────────────────────────
function brandingFor(userId) {
  let row = null;
  try { row = db.prepare('SELECT * FROM user_branding WHERE user_id = ?').get(userId); } catch (e) { row = null; }
  return row || { primary_colour: '#1B2A4A', accent_colour: '#F59E0B', company_name: null, logo_filename: null };
}
function reportRooms(s) {
  return surveyRooms(s.id).map((r) => {
    const room = { ...r };
    const q = G.quantities(r);
    const photos = roomPhotos(r.id).map((p) => ({ id: p.id, render_of: p.render_of || null, path: path.join(photosDir, path.basename(p.thumb_filename || p.filename)), caption: p.caption, kind: p.kind, ai_notes: p.ai_notes }));
    return { room, quantities: q, photos };
  });
}

router.get('/:id/report.pdf', (req, res) => {
  try {
    const s = getSurvey(req.params.id, req.user.id);
    if (!s) return res.status(404).json({ error: 'Survey not found.' });
    const userInfo = db.prepare('SELECT email, full_name, company FROM users WHERE id = ?').get(req.user.id);
    require('./surveyPdf').streamSurveyPdf(res, { survey: s, rooms: reportRooms(s), branding: brandingFor(req.user.id), userInfo });
  } catch (err) { console.error('[Surveys] report error:', err); if (!res.headersSent) res.status(500).json({ error: 'Could not build the report.' }); else res.end(); }
});

router.get('/:id/schedule.xlsx', async (req, res) => {
  try {
    const s = getSurvey(req.params.id, req.user.id);
    if (!s) return res.status(404).json({ error: 'Survey not found.' });
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    wb.creator = 'AI QS';
    const rooms = reportRooms(s);
    const ws = wb.addWorksheet('Rooms');
    ws.columns = [
      { header: 'Room', key: 'name', width: 22 }, { header: 'Type', key: 'type', width: 16 }, { header: 'Floor', key: 'floor', width: 10 },
      { header: 'Length (m)', key: 'l', width: 11 }, { header: 'Width (m)', key: 'w', width: 11 }, { header: 'Height (m)', key: 'h', width: 11 }, { header: 'Source', key: 'src', width: 11 },
      { header: 'Floor m²', key: 'floor_m2', width: 10 }, { header: 'Ceiling m²', key: 'ceiling_m2', width: 11 }, { header: 'Walls gross m²', key: 'wall_gross_m2', width: 14 }, { header: 'Openings m²', key: 'openings_m2', width: 12 }, { header: 'Walls net m²', key: 'wall_net_m2', width: 12 },
      { header: 'Perimeter m', key: 'perimeter_m', width: 12 }, { header: 'Skirting m', key: 'skirting_m', width: 11 }, { header: 'Coving m', key: 'coving_m', width: 10 }, { header: 'Volume m³', key: 'volume_m3', width: 10 },
      { header: 'Doors', key: 'doors', width: 7 }, { header: 'Windows', key: 'windows', width: 9 }, { header: 'Work wanted', key: 'work', width: 40 }, { header: 'Condition', key: 'cond', width: 40 },
    ];
    ws.getRow(1).font = { bold: true };
    for (const { room, quantities: q } of rooms) {
      ws.addRow({ name: room.name, type: room.room_type || '', floor: room.floor_level || '', l: room.length_m, w: room.width_m, h: q.height_m, src: room.dims_source, floor_m2: q.floor_m2, ceiling_m2: q.ceiling_m2, wall_gross_m2: q.wall_gross_m2, openings_m2: q.openings_m2, wall_net_m2: q.wall_net_m2, perimeter_m: q.perimeter_m, skirting_m: q.skirting_m, coving_m: q.coving_m, volume_m3: q.volume_m3, doors: q.doors, windows: q.windows, work: room.work_wanted || '', cond: room.condition_notes || '' });
    }
    const totals = surveyTotals(rooms.map(({ room, quantities: q }) => ({ quantities: q, status: statusOf(room, q), photo_count: 0 })));
    const tr = ws.addRow({ name: 'TOTAL', floor_m2: totals.floor_m2, ceiling_m2: totals.ceiling_m2, wall_net_m2: totals.wall_net_m2, perimeter_m: totals.perimeter_m, doors: totals.doors, windows: totals.windows });
    tr.font = { bold: true };
    const wo = wb.addWorksheet('Openings');
    wo.columns = [{ header: 'Room', key: 'room', width: 22 }, { header: 'Type', key: 'kind', width: 26 }, { header: 'Count', key: 'count', width: 7 }, { header: 'Width (m)', key: 'w', width: 10 }, { header: 'Height (m)', key: 'h', width: 10 }, { header: 'Area m²', key: 'a', width: 9 }, { header: 'Wall', key: 'wall', width: 6 }, { header: 'Notes', key: 'notes', width: 30 }, { header: 'Source', key: 'src', width: 10 }];
    wo.getRow(1).font = { bold: true };
    for (const { room } of rooms) for (const o of G.openingsOf(room)) wo.addRow({ room: room.name, kind: G.openingName(o), count: o.count, w: o.width_m, h: o.height_m, a: Math.round(o.width_m * o.height_m * o.count * 100) / 100, wall: o.wall || '', notes: o.notes || '', src: o.source });
    const wf = wb.addWorksheet('Features');
    wf.columns = [{ header: 'Room', key: 'room', width: 22 }, { header: 'Item', key: 'item', width: 28 }, { header: 'Count', key: 'count', width: 7 }, { header: 'Notes', key: 'notes', width: 40 }, { header: 'Source', key: 'src', width: 10 }];
    wf.getRow(1).font = { bold: true };
    for (const { room } of rooms) for (const f of (G.parseJson(room.features, []) || [])) wf.addRow({ room: room.name, item: f.item, count: f.count, notes: f.notes || '', src: f.source || '' });
    const wn = wb.addWorksheet('Finishes & notes');
    wn.columns = [{ header: 'Room', key: 'room', width: 22 }, { header: 'Floor', key: 'floor', width: 26 }, { header: 'Walls', key: 'walls', width: 26 }, { header: 'Ceiling', key: 'ceiling', width: 26 }, { header: 'Woodwork', key: 'wood', width: 26 }, { header: 'Hazards', key: 'haz', width: 36 }, { header: 'Builder notes', key: 'notes', width: 50 }];
    wn.getRow(1).font = { bold: true };
    const finStr = (f) => (f ? [f.type, f.condition].filter(Boolean).join(' — ') : '');
    for (const { room } of rooms) { const fin = G.parseJson(room.finishes, null) || {}; wn.addRow({ room: room.name, floor: finStr(fin.floor), walls: finStr(fin.walls), ceiling: finStr(fin.ceiling), wood: finStr(fin.woodwork), haz: (G.parseJson(room.hazards, []) || []).join('; '), notes: (G.parseJson(room.notes, []) || []).map((n) => n.text).join(' | ') }); }
    const safe = String(s.title || 'survey').replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="' + safe + '-room-schedule.xlsx"');
    await require('./docTemplates').writeXlsxStream(wb, res);
    res.end();
  } catch (err) { console.error('[Surveys] schedule error:', err); if (!res.headersSent) res.status(500).json({ error: 'Could not build the schedule.' }); else res.end(); }
});

// ── Joining rooms scanned on their own into one floor plan ───────────────────
// The floor plan page gets every scanned room's own plan (walls, doors and
// windows, its doorways and which way is into the room) and where each room
// on the floor being arranged sits. ?group= a floor already drawn; without
// one, a new floor is started. Rooms on another floor say which.
function layoutRoom(r, placement, otherFloor) {
  const plan = G.planOfRoom(r);
  if (!plan || !Array.isArray(plan.walls) || !plan.walls.length) return null;
  const opening = (o) => ({ kind: o.kind, from: o.from, to: o.to, width_m: o.width_m, ...(o.leaves === 2 ? { leaves: 2 } : {}), ...(o.glazed ? { glazed: true } : {}) });
  return {
    id: r.id, name: r.name || 'Room', floor_level: r.floor_level || null, placement: placement || null, other_floor: otherFloor || null,
    plan: { walls: plan.walls.map((w) => ({ label: w.label, a: w.a, b: w.b, openings: (w.openings || []).map(opening) })), outline: plan.outline, centroid: plan.centroid, bounds: plan.bounds, floor_m2: plan.floor_m2 },
    doorways: G.doorwaysOf(plan),
  };
}
router.get('/:id/floor-layout', (req, res) => {
  try {
    const s = getSurvey(req.params.id, req.user.id);
    if (!s) return res.status(404).json({ error: 'Survey not found.' });
    const rows = surveyRooms(s.id).filter((r) => r.capture);
    const groups = groupsOf(rows);
    const asked = String(req.query.group || '');
    const group = groups.has(asked) ? asked : null;
    const mine = group ? groups.get(group) : [];
    // A floor scanned in one go is opened where the scan put each room.
    const natural = group && !isJoined(mine) ? G.naturalPlacements(mine) : {};
    const floorName = (g) => { const l = groups.get(g); return l[0].floor_level ? l[0].floor_level + ' floor plan' : 'another floor plan'; };
    const rooms = rows.map((r) => {
      const on = !!group && r.scan_group === group;
      const placement = on ? (G.placementOf(r.plan_place) || natural[r.id] || null) : null;
      return layoutRoom(r, placement, !on && r.scan_group && groups.has(r.scan_group) ? floorName(r.scan_group) : null);
    }).filter(Boolean);
    res.json({ title: s.title || '', address: s.address || '', group, floor_level: mine.length ? mine[0].floor_level || null : null, rooms, wall_gap_m: G.WALL_GAP_M });
  } catch (err) { console.error('[Surveys] floor layout error:', err); res.status(500).json({ error: 'Could not open the floor plan.' }); }
});

// Where a room could join the rooms already down: at a doorway they share.
// body: { room_id, placed: [{ id, angle, x, y }] } (as arranged, not yet saved).
router.post('/:id/floor-layout/suggest', (req, res) => {
  try {
    const s = getSurvey(req.params.id, req.user.id);
    if (!s) return res.status(404).json({ error: 'Survey not found.' });
    const byId = new Map(surveyRooms(s.id).filter((r) => r.capture).map((r) => [r.id, r]));
    const b = req.body || {};
    const room = byId.get(String(b.room_id || ''));
    if (!room) return res.status(404).json({ error: 'That room has no scan to place.' });
    const placed = (Array.isArray(b.placed) ? b.placed : []).slice(0, 40).map((p) => {
      const r = p && byId.get(String(p.id)); const pl = p && G.placementOf(p);
      return r && pl && r.id !== room.id ? { id: r.id, name: r.name, plan: G.planOfRoom(r), placement: pl } : null;
    }).filter(Boolean);
    res.json({ candidates: G.suggestPlacements(placed, { plan: G.planOfRoom(room) }) });
  } catch (err) { console.error('[Surveys] floor suggest error:', err); res.status(500).json({ error: 'Could not work out where that room goes.' }); }
});

// Save the floor: the rooms on it and where each sits. Rooms that were on it
// and aren't now come off it; a room from another floor moves to this one.
router.put('/:id/floor-layout', (req, res) => {
  try {
    const s = getSurvey(req.params.id, req.user.id);
    if (!s) return res.status(404).json({ error: 'Survey not found.' });
    const rows = surveyRooms(s.id);
    const byId = new Map(rows.filter((r) => r.capture).map((r) => [r.id, r]));
    const b = req.body || {};
    const list = []; const seen = new Set();
    for (const p of (Array.isArray(b.rooms) ? b.rooms : []).slice(0, 40)) {
      const r = p && byId.get(String(p.id)); const pl = p && G.placementOf(p);
      if (r && pl && !seen.has(r.id)) { seen.add(r.id); list.push({ r, pl }); }
    }
    const given = String(b.group || '');
    const group = /^[\w-]{6,64}$/.test(given) && rows.some((r) => r.scan_group === given) ? given : 'join-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const off = db.prepare('UPDATE survey_rooms SET scan_group = NULL, plan_place = NULL WHERE id = ?');
    const put = db.prepare('UPDATE survey_rooms SET scan_group = ?, plan_place = ? WHERE id = ?');
    db.transaction(() => {
      for (const r of rows) if (r.scan_group === group && !seen.has(r.id)) off.run(r.id);
      for (const { r, pl } of list) put.run(group, JSON.stringify({ angle: Math.round(pl.angle * 1e6) / 1e6, x: Math.round(pl.x * 1000) / 1000, y: Math.round(pl.y * 1000) / 1000 }), r.id);
    })();
    touchSurvey(s.id);
    res.json({ group: list.length >= 2 ? group : null, floorplans: floorPlans(surveyRooms(s.id)) });
  } catch (err) { console.error('[Surveys] floor save error:', err); res.status(500).json({ error: 'Could not save the floor plan.' }); }
});

router.get('/:id/plan.pdf', (req, res) => {
  try {
    const s = getSurvey(req.params.id, req.user.id);
    if (!s) return res.status(404).json({ error: 'Survey not found.' });
    const rows = surveyRooms(s.id).filter((r) => r.capture);
    // Each room squared up with its taped walls applied, as on its page; a
    // floor scanned in one go first, as one sheet with every room in place.
    const rooms = rows.map((r) => { const p = G.prepareCapture(G.withOpeningEdits(G.parseJson(r.capture, null), r.openings), r.wall_fixes); return { room: p && p.capture, label: r.name || 'Room' }; }).filter((r) => r.room && Array.isArray(r.room.walls) && r.room.walls.length);
    if (!rooms.length) return res.status(400).json({ error: 'A measured plan needs a LiDAR-scanned room — none in this survey yet.' });
    for (const g of [...groupsOf(rows).entries()].reverse()) {
      const merged = isJoined(g[1]) ? G.placedFloorCapture(g[1]) : G.floorCaptureOf(g[1]);
      if (merged) rooms.unshift({ room: merged.capture, label: (g[1][0].floor_level ? g[1][0].floor_level + ' floor' : 'Floor') + ' — ' + g[1].length + ' rooms', rooms: merged.labels });
    }
    require('./floorPlanPdf').streamFloorPlanPdf(res, rooms, { company: req.user.company, filename: String(s.title || 'floor-plan').replace(/[^a-z0-9]+/gi, '-').toLowerCase() + '-plan' });
  } catch (err) { console.error('[Surveys] plan error:', err); if (!res.headersSent) res.status(500).json({ error: 'Could not draw the plan.' }); else res.end(); }
});

// ── Re-reading scanned rooms ─────────────────────────────────────────────────
// How a scan is read has improved since the first ones were taken (openings
// placed on their walls; the plan squared up with the walls lettered
// clockwise from the top). This re-derives a room from its stored scan:
// walls, overall size, the measured openings (keeping any the builder or the
// AI added) and the LiDAR note, for any room whose wall list no longer
// matches what the scan reads as today.
//
// It is NOT run at startup any more. It used to run on every deploy, and it
// cannot tell a room read by an older version from one the builder corrected
// by hand, so it put the scanned walls, sizes and doors and windows back over
// the builder's corrections. New scans are read with the current reading when
// they arrive. Run it only on purpose, for rooms nobody has edited.
function resyncScannedRooms() {
  let rows = [];
  try { rows = db.prepare("SELECT * FROM survey_rooms WHERE capture IS NOT NULL AND capture != ''").all(); } catch (e) { return 0; }
  let n = 0;
  for (const r of rows) {
    try {
      const fresh = importRoomPlan(G.parseJson(r.capture, null), r);
      const key = (list) => JSON.stringify((list || []).map((w) => [w.label, w.length_m]));
      const current = G.parseJson(r.openings, []) || [];
      const wallsChanged = key(G.parseJson(r.walls, [])) !== key(fresh.walls);
      const unplaced = current.some((o) => o.source === 'measured' && !o.wall);
      if (!wallsChanged && !unplaced) {
        // Read before doors and windows kept their place in the scan: each
        // measured one is matched to today's reading by wall and size, and
        // takes on what it reads as now (a window that is really glazed
        // doors, a door wide enough to be a pair). One the builder had
        // already changed keeps their type, and every note and count stays.
        const free = fresh.openings.filter((f) => f.ref);
        let changed = false;
        const next = current.map((o) => {
          if (!o || o.source !== 'measured' || o.ref) return o;
          const i = free.findIndex((f) => f.wall === o.wall && Math.abs(f.width_m - G.num(o.width_m)) < 0.015 && Math.abs(f.height_m - G.num(o.height_m)) < 0.015);
          if (i < 0) return o;
          const f = free.splice(i, 1)[0];
          changed = true;
          if (o.kind !== (f.scanned || f.kind)) return { ...o, ref: f.ref };
          return { ...f, id: o.id || f.id, count: o.count || 1, notes: o.notes || '' };
        });
        if (changed) { saveRoom(r, { openings: next }); n++; }
        continue;
      }
      const kept = current.filter((o) => o.source && o.source !== 'measured');
      const assumptions = (G.parseJson(r.assumptions, []) || []).filter((a) => !/^Measured by LiDAR scan/.test(String(a)));
      saveRoom(r, { walls: fresh.walls, length_m: fresh.length_m, width_m: fresh.width_m, openings: [...kept, ...fresh.openings], assumptions: [...fresh.assumptions, ...assumptions] });
      n++;
    } catch (e) { /* leave that room as it is */ }
  }
  if (n) console.log('[Surveys] brought ' + n + ' scanned room' + (n === 1 ? '' : 's') + ' in step with the current plan reading');
  return n;
}

module.exports = router;
module.exports._internals = { importRoomPlan, roomFieldsFrom, statusOf, surveyTotals, photosDir, resyncScannedRooms, renderInput, floorPlans };
