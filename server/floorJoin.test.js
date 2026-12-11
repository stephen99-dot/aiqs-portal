// Rooms scanned one at a time joined into one floor plan. Each scan has its
// own frame (the phone started somewhere new), so nothing says where a room
// sits beside the others: it goes against the room it shares a doorway with,
// the builder can move and turn it, and the floor is saved as each room's
// place. The job page, the plans PDF and a rescan all keep to it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aiqs-join-'));
process.env.AIQS_DATA_DIR = TMP;
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';
process.env.MAX_ROLLOUT = 'all';

const G = require('./surveyGeometry');
const FP = require('./floorPlanGeometry');

// A RoomPlan transform (column-major): turned `deg` about the vertical,
// centred at x, y, z (y up, metres).
function T(x, z, deg, y = 0) {
  const a = (deg * Math.PI) / 180; const c = Math.cos(a); const s = Math.sin(a);
  return [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, x, y, z, 1];
}
const at = (sill, h) => -1.2 + sill + h / 2;
const wall = (x, z, len, deg) => ({ dimensions: [len, 2.4, 0.1], transform: T(x, z, deg) });
const door = (x, z, deg, w = 0.82) => ({ dimensions: [w, 2.0, 0.1], transform: T(x, z, deg, at(0, 2)) });

// In the real house: a 2 × 4 m hall with a door through to a 4 × 4 m kitchen
// beside it (10 cm of wall between), and the front door at the far end.
const hall = { walls: [wall(1, 0, 2, 0), wall(1, 4, 2, 0), wall(0, 2, 4, 90), wall(2, 2, 4, 90)], doors: [door(2, 2, 90), door(1, 4, 0, 0.9)], windows: [] };
const kitchen = { walls: [wall(4.1, 0, 4, 0), wall(4.1, 4, 4, 0), wall(2.1, 2, 4, 90), wall(6.1, 2, 4, 90)], doors: [door(2.1, 2, 90)], windows: [{ dimensions: [1.2, 1.1, 0.1], transform: T(4.1, 0, 0, at(0.9, 1.1)) }] };
// Each scanned on its own: turned and moved however the phone started.
const own = (c, rad, dx, dz) => G.moveCapture(G.rotateCapture(c, rad), dx, dz);
const hallScan = own(hall, 0.7, 3, -5);
const kitchenScan = own(kitchen, -1.9, -2, 8);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

test('a room goes against the room it shares a doorway with', () => {
  const H = G.planFromCapture(hallScan, 'Hall');
  const K = G.planFromCapture(kitchenScan, 'Kitchen');
  assert.equal(G.doorwaysOf(H).length, 2, 'both hall doors are doorways');
  assert.equal(G.doorwaysOf(K).length, 1, 'the kitchen window is not');
  const placed = [{ id: 'h', name: 'Hall', plan: H, placement: { angle: 0, x: 0, y: 0 } }];
  const cands = G.suggestPlacements(placed, { plan: K });
  assert.ok(cands.length >= 1 && cands[0].via, 'a doorway is found');
  assert.equal(cands[0].via.room_name, 'Hall');
  const fp = G.placedFloorPlan([...placed, { id: 'k', name: 'Kitchen', plan: K, placement: cands[0] }]);
  // As built: 4.0 m deep, 2 + 0.1 + 4 = 6.1 m across, the two rooms' middles 3.1 m apart.
  const dims = [fp.bounds.w, fp.bounds.h].sort((a, b) => a - b);
  assert.ok(Math.abs(dims[0] - 4) < 0.02 && Math.abs(dims[1] - 6.1) < 0.02, 'floor ' + dims.join(' × '));
  assert.ok(Math.abs(dist(fp.rooms[0].centroid, fp.rooms[1].centroid) - 3.1) < 0.02);
  // A room first down stays where it is.
  assert.deepEqual(G.suggestPlacements([], { plan: K }).map((c) => [c.angle, c.x, c.y]), [[0, 0, 0]]);
});

test('a floor scanned in one go is laid out the same either way', () => {
  const turnW = (c) => own(c, 0.4, 1, 2);
  const rows = [{ id: 'h', name: 'Hall', capture: JSON.stringify(turnW(hall)) }, { id: 'k', name: 'Kitchen', capture: JSON.stringify(turnW(kitchen)) }];
  const scanned = G.floorPlanOf(rows);
  const nat = G.naturalPlacements(rows);
  const placed = G.placedFloorPlan(rows.map((r) => ({ id: r.id, name: r.name, plan: G.planFromCapture(JSON.parse(r.capture), r.name), placement: nat[r.id] })));
  assert.ok(Math.abs(scanned.bounds.w - placed.bounds.w) < 0.01 && Math.abs(scanned.bounds.h - placed.bounds.h) < 0.01);
  scanned.rooms.forEach((r, i) => assert.ok(dist(r.centroid, placed.rooms[i].centroid) < 0.01, r.name + ' in the same place'));
});

test('the plans PDF draws the joined floor as one', () => {
  const H = G.planFromCapture(hallScan, 'Hall');
  const K = G.planFromCapture(kitchenScan, 'Kitchen');
  const c = G.suggestPlacements([{ id: 'h', name: 'Hall', plan: H, placement: { angle: 0, x: 0, y: 0 } }], { plan: K })[0];
  const rows = [
    { id: 'h', name: 'Hall', capture: JSON.stringify(hallScan), plan_place: JSON.stringify({ angle: 0, x: 0, y: 0 }) },
    { id: 'k', name: 'Kitchen', capture: JSON.stringify(kitchenScan), plan_place: JSON.stringify(c) },
  ];
  const merged = G.placedFloorCapture(rows);
  const plan = FP.planOf(merged.capture, 'Floor');
  const dims = [plan.bounds.maxX - plan.bounds.minX, plan.bounds.maxZ - plan.bounds.minZ].sort((a, b) => a - b);
  assert.ok(Math.abs(dims[0] - 4) < 0.05 && Math.abs(dims[1] - 6.1) < 0.05, 'sheet ' + dims.join(' × '));
  assert.equal(plan.doorCount, 2, 'the doorway between the rooms counts once: it and the front door');
  assert.deepEqual(merged.labels.map((l) => [l.name, Math.round(l.floor_m2)]), [['Hall', 8], ['Kitchen', 16]]);
});

test('a placement from outside is checked', () => {
  assert.equal(G.placementOf(null), null);
  assert.equal(G.placementOf('{"angle":"x","x":0,"y":0}'), null);
  assert.equal(G.placementOf({ angle: 0, x: 9999, y: 0 }), null, 'off any floor');
  assert.deepEqual(G.placementOf('{"angle":1,"x":2,"y":3}'), { angle: 1, x: 2, y: 3 });
});

// ── Through the routes ──────────────────────────────────────────────────────
const db = require('./database');
const express = require('express');
const { generateToken } = require('./auth');
const app = express();
app.use(express.json({ limit: '15mb' }));
app.use('/api', require('./routes'));
app.use('/api/surveys', require('./roomSurveyRoutes'));
const server = app.listen(0);
test.after(() => server.close());

for (const [id, email] of [['a', 'alice@t.t'], ['b', 'bob@t.t']]) {
  db.prepare("INSERT INTO users (id, email, password_hash, full_name, company, role, country) VALUES (?, ?, 'x', ?, 'Co', 'client', 'GB')").run(id, email, id.toUpperCase());
}
const tokA = generateToken({ id: 'a', email: 'alice@t.t', role: 'client' });
const tokB = generateToken({ id: 'b', email: 'bob@t.t', role: 'client' });

function call(method, p, token, body) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const r = http.request({ host: '127.0.0.1', port: server.address().port, path: '/api/surveys' + p, method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, ...(data ? { 'Content-Length': data.length } : {}) } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const buf = Buffer.concat(chunks); let json = null; try { json = JSON.parse(buf.toString()); } catch (e) { /* a PDF */ } resolve({ status: res.statusCode, json, buf, type: res.headers['content-type'] }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}

test('join two rooms scanned on their own, save, reopen, rescan, take apart', async () => {
  const s = (await call('POST', '/', tokA, { title: 'Join job' })).json;
  const room = async (name, scan) => {
    const r = (await call('POST', '/' + s.id + '/rooms', tokA, { name })).json.room;
    const up = await call('POST', '/rooms/' + r.id + '/roomplan', tokA, { json: scan });
    assert.equal(up.status, 200, JSON.stringify(up.json));
    return r.id;
  };
  const h = await room('Hall', hallScan);
  const k = await room('Kitchen', kitchenScan);
  await call('POST', '/' + s.id + '/rooms', tokA, { name: 'Landing' }); // not scanned: not offered

  // Nothing joined yet: no floor plan, both rooms offered with no place.
  let lay = (await call('GET', '/' + s.id + '/floor-layout', tokA)).json;
  assert.equal(lay.group, null);
  assert.equal(lay.title, 'Join job');
  assert.deepEqual(lay.rooms.map((r) => r.name).sort(), ['Hall', 'Kitchen']);
  assert.ok(lay.rooms.every((r) => r.placement === null && r.doorways.length && r.plan.walls.length));
  assert.equal((await call('GET', '/' + s.id, tokA)).json.floorplans.length, 0);

  // The kitchen goes against the hall at their doorway.
  const sug = await call('POST', '/' + s.id + '/floor-layout/suggest', tokA, { room_id: k, placed: [{ id: h, angle: 0, x: 0, y: 0 }] });
  assert.equal(sug.status, 200);
  const best = sug.json.candidates[0];
  assert.equal(best.via.room_id, h);

  // One room alone is not a floor.
  let put = await call('PUT', '/' + s.id + '/floor-layout', tokA, { group: null, rooms: [{ id: h, angle: 0, x: 0, y: 0 }] });
  assert.equal(put.json.group, null);
  assert.equal(put.json.floorplans.length, 0);

  put = await call('PUT', '/' + s.id + '/floor-layout', tokA, { group: null, rooms: [{ id: h, angle: 0, x: 0, y: 0 }, { id: k, angle: best.angle, x: best.x, y: best.y }, { id: 'nope', angle: 0, x: 0, y: 0 }] });
  assert.equal(put.status, 200);
  const group = put.json.group;
  assert.match(group, /^join-/);
  assert.equal(put.json.floorplans.length, 1);
  const fp = put.json.floorplans[0];
  assert.equal(fp.joined, true);
  assert.equal(fp.rooms.length, 2);
  assert.ok(Math.abs(dist(fp.rooms[0].centroid, fp.rooms[1].centroid) - 3.1) < 0.02);

  // The job page shows it; reopening puts each room back where it was saved.
  assert.equal((await call('GET', '/' + s.id, tokA)).json.floorplans[0].group, group);
  lay = (await call('GET', '/' + s.id + '/floor-layout?group=' + group, tokA)).json;
  assert.equal(lay.group, group);
  const kPl = lay.rooms.find((r) => r.id === k).placement;
  assert.ok(Math.abs(kPl.x - best.x) < 0.002 && Math.abs(kPl.y - best.y) < 0.002 && Math.abs(kPl.angle - best.angle) < 1e-5);

  // The plans PDF leads with the floor.
  const pdf = await call('GET', '/' + s.id + '/plan.pdf', tokA);
  assert.equal(pdf.status, 200);
  assert.match(pdf.type, /pdf/);

  // Rescanning the kitchen keeps it on the floor, in its place.
  await call('POST', '/rooms/' + k + '/roomplan', tokA, { json: kitchenScan });
  const row = db.prepare('SELECT scan_group, plan_place FROM survey_rooms WHERE id = ?').get(k);
  assert.equal(row.scan_group, group);
  assert.ok(G.placementOf(row.plan_place));
  assert.equal((await call('GET', '/' + s.id, tokA)).json.floorplans.length, 1);

  // Someone else can't see or change it.
  assert.equal((await call('GET', '/' + s.id + '/floor-layout', tokB)).status, 404);
  assert.equal((await call('PUT', '/' + s.id + '/floor-layout', tokB, { group, rooms: [] })).status, 404);
  assert.equal((await call('POST', '/' + s.id + '/floor-layout/suggest', tokB, { room_id: k, placed: [] })).status, 404);

  // Taking a room off leaves one: the floor plan goes, each room keeps its own.
  put = await call('PUT', '/' + s.id + '/floor-layout', tokA, { group, rooms: [{ id: h, angle: 0, x: 0, y: 0 }] });
  assert.equal(put.json.group, null);
  assert.equal(put.json.floorplans.length, 0);
  const off = db.prepare('SELECT scan_group, plan_place FROM survey_rooms WHERE id = ?').get(k);
  assert.equal(off.scan_group, null);
  assert.equal(off.plan_place, null);
});

test('a room scanned in a whole-floor scan can be arranged by hand', async () => {
  const s = (await call('POST', '/', tokA, { title: 'Whole floor' })).json;
  const turnW = (c) => own(c, 0.4, 1, 2);
  const ids = [];
  for (const [name, scan] of [['Hall', turnW(hall)], ['Kitchen', turnW(kitchen)]]) {
    const r = (await call('POST', '/' + s.id + '/rooms', tokA, { name })).json.room;
    await call('POST', '/rooms/' + r.id + '/roomplan', tokA, { json: scan, scan_group: 'floor-abc123' });
    ids.push(r.id);
  }
  const before = (await call('GET', '/' + s.id, tokA)).json.floorplans[0];
  assert.equal(before.joined, false);
  // Opened where the scan put each room.
  const lay = (await call('GET', '/' + s.id + '/floor-layout?group=floor-abc123', tokA)).json;
  assert.equal(lay.group, 'floor-abc123');
  assert.ok(lay.rooms.every((r) => r.placement));
  // Saved as it is: same floor, now kept as placements under the same group.
  const put = await call('PUT', '/' + s.id + '/floor-layout', tokA, { group: 'floor-abc123', rooms: lay.rooms.map((r) => ({ id: r.id, ...r.placement })) });
  assert.equal(put.json.group, 'floor-abc123');
  const after = put.json.floorplans[0];
  assert.equal(after.joined, true);
  assert.ok(Math.abs(after.bounds.w - before.bounds.w) < 0.01 && Math.abs(after.bounds.h - before.bounds.h) < 0.01);
});
