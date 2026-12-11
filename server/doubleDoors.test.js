// Doors the LiDAR scanner can't name on its own: RoomPlan has no "double
// door", and it reads a glazed door as a window. Both are told from the size
// and where the opening sits, the builder can say what any of them really is,
// and rooms scanned before this are re-read without losing their corrections.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aiqs-doors-'));
process.env.AIQS_DATA_DIR = TMP;
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';

const G = require('./surveyGeometry');
const FP = require('./floorPlanGeometry');

// A RoomPlan transform (column-major): turned `deg` about the vertical,
// centred at x, y, z (y up, metres; the scan began at y = 0).
function T(x, z, deg, y = 0) {
  const a = (deg * Math.PI) / 180; const c = Math.cos(a); const s = Math.sin(a);
  return [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, x, y, z, 1];
}
const wall = (x, z, len, deg) => ({ dimensions: [len, 2.4, 0.1], transform: T(x, z, deg) });
// Walls 2.4 m high centred on y = 0, so the floor is at y = -1.2. Something
// `h` tall standing `sill` above the floor is centred at -1.2 + sill + h / 2.
const at = (sill, h) => -1.2 + sill + h / 2;

// A 5 m × 4 m kitchen: a door in the front wall, French doors in the back
// wall that the scanner called a window (glass from 5 cm up, 2.05 m tall),
// and a real window in the side wall, 0.9 m up.
function kitchen(extra) {
  return {
    walls: [wall(0, -2, 5, 0), wall(0, 2, 5, 0), wall(-2.5, 0, 4, 90), wall(2.5, 0, 4, 90)],
    doors: [{ dimensions: [0.9, 2.0, 0.1], transform: T(-1, 2, 0, at(0, 2.0)) }],
    windows: [
      { dimensions: [1.5, 2.05, 0.1], transform: T(0.5, -2, 0, at(0.05, 2.05)) },
      { dimensions: [1.0, 1.1, 0.1], transform: T(2.5, 0.5, 90, at(0.9, 1.1)) },
    ],
    ...(extra || {}),
  };
}
const onWalls = (plan) => plan.walls.flatMap((w) => (w.openings || []).map((o) => ({ ...o, wall: w.label })));

test('glass down to the floor is a pair of glazed doors; a window up a wall stays a window', () => {
  const plan = G.planFromCapture(kitchen(), 'Kitchen');
  const ops = onWalls(plan);
  assert.equal(ops.length, 3);
  const french = ops.find((o) => o.ref === 'w0');
  assert.equal(french.kind, 'door');
  assert.equal(french.glazed, true);
  assert.equal(french.leaves, 2, 'a 1.5 m door is a pair');
  assert.equal(french.scanned, 'window', 'what the scanner called it is kept');
  const win = ops.find((o) => o.ref === 'w1');
  assert.equal(win.kind, 'window');
  assert.equal(win.sill_m, 0.9, 'its sill, measured up from the floor');
  const door = ops.find((o) => o.ref === 'd0');
  assert.equal(door.kind, 'door');
  assert.equal(door.leaves, undefined, 'a 0.9 m door is a single');
  assert.equal(door.glazed, undefined);
  // The floor plan PDF counts them as read.
  const raw = FP.planOf(kitchen(), 'Kitchen');
  assert.equal(raw.doorCount, 2);
  assert.equal(raw.windowCount, 1);
});

test('the walls keep their letters whatever the doors are read or corrected as', () => {
  // Turned so the French doors' wall comes first in the scan.
  const turned = (c) => ({ ...c, walls: [c.walls[1], c.walls[0], c.walls[2], c.walls[3]].reverse() });
  const letters = (plan) => onWalls(plan).map((o) => (o.scanned || o.kind) + '@' + o.wall).sort().join(' ');
  const plain = G.planFromCapture(turned(kitchen({ windows: [kitchen().windows[0]].map((w) => ({ ...w, transform: T(0.5, -2, 0, at(0.9, 1.1)), dimensions: [1.5, 1.1, 0.1] })) })), 'Kitchen');
  const read = G.planFromCapture(turned(kitchen()), 'Kitchen');
  const doorWall = (p) => onWalls(p).find((o) => o.ref === 'd0').wall;
  assert.equal(doorWall(read), doorWall(plain), 'the door stays on the same wall letter: ' + letters(read) + ' / ' + letters(plain));
  const fixed = G.planFromCapture(turned(kitchen()), 'Kitchen', { openings: [{ ref: 'd0', kind: 'window', width_m: 0.9, height_m: 2, source: 'measured' }] });
  assert.equal(doorWall(fixed), doorWall(plain), 'and when the builder corrects the door');
});

test('a wide door is a pair, and two doors side by side are one pair', () => {
  const wide = G.planFromCapture(kitchen({ doors: [{ dimensions: [1.5, 2.0, 0.1], transform: T(0, 2, 0, at(0, 2)) }], windows: [] }), 'Lounge');
  const w = onWalls(wide);
  assert.equal(w.length, 1);
  assert.equal(w[0].leaves, 2);
  assert.equal(w[0].glazed, undefined);
  // Two 0.75 m leaves scanned as two doors, 1 cm apart.
  const two = kitchen({ doors: [{ dimensions: [0.75, 2.0, 0.1], transform: T(0.6, 2, 0, at(0, 2)) }, { dimensions: [0.75, 2.0, 0.1], transform: T(1.36, 2, 0, at(0, 2)) }], windows: [] });
  const pair = onWalls(G.planFromCapture(two, 'Lounge'));
  assert.equal(pair.length, 1, 'one pair, not two doors: ' + JSON.stringify(pair));
  assert.equal(pair[0].leaves, 2);
  assert.equal(pair[0].ref, 'd0+d1');
  assert.ok(Math.abs(pair[0].width_m - 1.51) < 0.02, 'the pair is as wide as both leaves: ' + pair[0].width_m);
  // Two doors well apart stay two doors.
  const apart = kitchen({ doors: [{ dimensions: [0.8, 2.0, 0.1], transform: T(-1.5, 2, 0, at(0, 2)) }, { dimensions: [0.8, 2.0, 0.1], transform: T(1.5, 2, 0, at(0, 2)) }], windows: [] });
  assert.equal(onWalls(G.planFromCapture(apart, 'Hall')).length, 2);
  // A tall window starting well up the wall is still a window.
  const high = kitchen({ doors: [], windows: [{ dimensions: [1.2, 1.5, 0.1], transform: T(0, -2, 0, at(0.75, 1.5)) }] });
  assert.equal(onWalls(G.planFromCapture(high, 'Hall'))[0].kind, 'window');
});

test('the scan comes in as door sets for pricing, each opening once, and the scan check says what it read', () => {
  const { importRoomPlan } = require('./roomSurveyRoutes')._internals;
  const got = importRoomPlan(kitchen(), { name: 'Kitchen' });
  assert.equal(got.openings.length, 3, 'the glazed doors are not added again as a loose window: ' + JSON.stringify(got.openings));
  assert.ok(got.openings.every((o) => o.wall && o.ref && o.source === 'measured'));
  const french = got.openings.find((o) => o.ref === 'w0');
  assert.deepEqual([french.kind, french.leaves, french.glazed, french.scanned], ['door', 2, true, 'window']);
  assert.equal(G.openingName(french), 'Glazed double doors (French or patio)');
  const room = { name: 'Kitchen', shape: 'custom', dims_source: 'measured', capture: JSON.stringify(kitchen()), walls: JSON.stringify(got.walls), floor_area_override_m2: got.floor_area_override_m2, height_m: got.height_m, length_m: got.length_m, width_m: got.width_m, openings: JSON.stringify(got.openings) };
  const q = G.quantities(room);
  assert.equal(q.doors, 2); assert.equal(q.windows, 1); assert.equal(q.double_doors, 1); assert.equal(q.glazed_doors, 1);
  assert.equal(q.window_m2, 1.1, 'only the real window is window area');
  const text = G.describeForPricing(room, q, null);
  assert.match(text, /Doors 2, windows 1/);
  assert.match(text, /Door sets: Glazed double doors \(French or patio\) 1\.5 × 2\.05 m on wall [A-D]/);
  const check = G.scanCheck(room, G.planFromCapture(kitchen(), 'Kitchen', { openings: got.openings }));
  const said = check.items.find((i) => i.code === 'doors_read');
  assert.ok(said && /comes down to the floor, so it's down as glazed double doors \(French or patio\)/.test(said.text), JSON.stringify(check.items));
  // A capture with no positions still lists every opening, without a wall.
  const flat = importRoomPlan({ walls: [{ dimensions: [4, 2.4, 0.1] }, { dimensions: [3, 2.4, 0.1] }], doors: [{ dimensions: [0.8, 2] }], windows: [{ dimensions: [1, 1] }] }, { name: 'x' });
  assert.deepEqual(flat.openings.map((o) => [o.kind, o.wall]), [['door', null], ['window', null]]);
});

test('the builder says what an opening really is, and every drawing shows it', () => {
  const { importRoomPlan } = require('./roomSurveyRoutes')._internals;
  const got = importRoomPlan(kitchen(), { name: 'Kitchen' });
  // The builder says the glass is a window after all, and the side window is a single glazed door.
  const edited = got.openings.map((o) => (o.ref === 'w0' ? { ...o, kind: 'window', leaves: 1, glazed: false } : o.ref === 'w1' ? { ...o, kind: 'door', leaves: 1, glazed: true } : o));
  const plan = G.planFromCapture(kitchen(), 'Kitchen', { openings: edited });
  const ops = onWalls(plan);
  assert.equal(ops.find((o) => o.ref === 'w0').kind, 'window');
  assert.equal(ops.find((o) => o.ref === 'w0').leaves, undefined);
  assert.deepEqual([ops.find((o) => o.ref === 'w1').kind, ops.find((o) => o.ref === 'w1').glazed, ops.find((o) => o.ref === 'w1').edited], ['door', true, true]);
  assert.ok(!G.scanCheck({ shape: 'custom', openings: JSON.stringify(edited) }, plan).items.some((i) => i.code === 'doors_read'), 'nothing to point out once the builder has said');
  // A pair the builder calls a single door stays one opening, drawn single.
  const twoLeaves = kitchen({ doors: [{ dimensions: [0.75, 2.0, 0.1], transform: T(0.6, 2, 0, at(0, 2)) }, { dimensions: [0.75, 2.0, 0.1], transform: T(1.36, 2, 0, at(0, 2)) }], windows: [] });
  const single = onWalls(G.planFromCapture(twoLeaves, 'Hall', { openings: [{ kind: 'door', width_m: 1.51, height_m: 2, ref: 'd0+d1', source: 'measured' }] }));
  assert.equal(single.length, 1); assert.equal(single[0].leaves, undefined);
  // Saving keeps the type (and drops what makes no sense on a window).
  const { roomFieldsFrom } = require('./roomSurveyRoutes')._internals;
  const f = roomFieldsFrom({ openings: [{ kind: 'door', leaves: 2, glazed: true, width_m: 1.5, height_m: 2.05, ref: 'w0', scanned: 'window', source: 'measured' }, { kind: 'window', leaves: 2, glazed: true, width_m: 1, height_m: 1, ref: 'nonsense' }] }, 'u1');
  assert.deepEqual([f.openings[0].leaves, f.openings[0].glazed, f.openings[0].ref, f.openings[0].scanned, f.openings[0].source], [2, true, 'w0', 'window', 'measured']);
  assert.deepEqual([f.openings[1].leaves, f.openings[1].glazed, f.openings[1].ref], [undefined, undefined, undefined]);
  // The floor plan of two rooms scanned together draws the corrected types too.
  const fp = G.floorPlanOf([{ id: 'k', name: 'Kitchen', capture: JSON.stringify(kitchen()), openings: JSON.stringify(edited) }, { id: 'h', name: 'Hall', capture: JSON.stringify(kitchen()) }]);
  const kOps = fp.rooms.find((r) => r.id === 'k').walls.flatMap((w) => w.openings);
  const hOps = fp.rooms.find((r) => r.id === 'h').walls.flatMap((w) => w.openings);
  assert.equal(kOps.filter((o) => o.kind === 'door').length, 2, 'kitchen: its door and the side glazed door');
  assert.equal(hOps.filter((o) => o.kind === 'door' && o.leaves === 2 && o.glazed).length, 1, 'hall: the glazed pair as read');
});

test('rooms scanned before are re-read: the glazed doors come in, a type the builder changed stays', () => {
  const db = require('./database');
  const { importRoomPlan, resyncScannedRooms } = require('./roomSurveyRoutes')._internals;
  const fresh = importRoomPlan(kitchen(), { name: 'Kitchen' });
  // As the old reading stored them: the scanner's own kinds, no ref.
  const old = fresh.openings.map((o) => ({ id: o.id, kind: o.scanned || o.kind, width_m: o.width_m, height_m: o.height_m, count: 1, wall: o.wall, notes: '', source: 'measured' }));
  old[0].notes = 'to the hall';
  const side = old.findIndex((o) => o.width_m === 1);
  old[side].kind = 'opening';   // the builder had already changed this one
  old.push({ id: 'mine', kind: 'window', width_m: 0.6, height_m: 0.6, count: 1, wall: null, notes: '', source: 'user' });
  db.prepare("INSERT INTO users (id, email, password_hash, full_name, role) VALUES ('u1', 'u1@t.t', 'x', 'U One', 'client')").run();
  db.prepare("INSERT INTO room_surveys (id, user_id, title) VALUES ('s1', 'u1', 'Test job')").run();
  db.prepare("INSERT INTO survey_rooms (id, survey_id, user_id, name, shape, dims_source, walls, openings, capture) VALUES ('r1', 's1', 'u1', 'Kitchen', 'custom', 'measured', ?, ?, ?)")
    .run(JSON.stringify(fresh.walls), JSON.stringify(old), JSON.stringify(kitchen()));
  assert.equal(resyncScannedRooms(), 1);
  const after = JSON.parse(db.prepare("SELECT openings FROM survey_rooms WHERE id = 'r1'").get().openings);
  assert.equal(after.length, 4);
  const french = after.find((o) => o.ref === 'w0');
  assert.deepEqual([french.kind, french.leaves, french.glazed], ['door', 2, true]);
  assert.equal(after[0].notes, 'to the hall', 'notes kept');
  assert.equal(after[0].id, old[0].id, 'ids kept');
  assert.deepEqual([after[side].kind, after[side].ref], ['opening', 'w1'], 'the builder\'s change kept, now tied to the scan');
  assert.ok(after.some((o) => o.id === 'mine'), 'the builder\'s own window kept');
  const q = JSON.parse(db.prepare("SELECT quantities FROM survey_rooms WHERE id = 'r1'").get().quantities);
  assert.equal(q.doors, 2);
  assert.equal(resyncScannedRooms(), 0, 'nothing left to re-read');
});
