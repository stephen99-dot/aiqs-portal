// The LiDAR scan, read more carefully: the scan check, one wall taped,
// sloped walls, the scanner's own floor reading, what it saw in the room
// (for pricing) and rooms scanned in one go laid out on one floor.
const test = require('node:test');
const assert = require('node:assert');
const G = require('./surveyGeometry');

// A RoomPlan transform (16 numbers, column-major): turned `deg` about the
// vertical, centred at x, y, z. RoomPlan's own frame: y up, metres.
function T(x, z, deg, y = 0) {
  const a = (deg * Math.PI) / 180; const c = Math.cos(a); const s = Math.sin(a);
  return [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, x, y, z, 1];
}
const wall = (x, z, len, deg, extra) => ({ dimensions: [len, 2.4, 0.1], transform: T(x, z, deg), ...(extra || {}) });

// A 5 m × 4 m kitchen: walls centred on the origin, 2.4 m high (so the floor
// is 1.2 m below the origin), a door in the front wall, a window in the back.
function kitchen(extra) {
  return {
    walls: [wall(0, -2, 5, 0), wall(0, 2, 5, 0), wall(-2.5, 0, 4, 90), wall(2.5, 0, 4, 90)],
    doors: [{ dimensions: [0.9, 2.0, 0.1], transform: T(-1, 2, 0) }],
    windows: [{ dimensions: [1.2, 1.1, 0.1], transform: T(0, -2, 0) }],
    objects: [
      { category: 'storage', dimensions: [0.6, 0.9, 0.6], transform: T(-1.5, -1.7, 0, -0.75) },   // base unit, on the floor
      { category: 'storage', dimensions: [0.6, 0.9, 0.6], transform: T(-0.9, -1.7, 0, -0.75) },   // base unit
      { category: 'storage', dimensions: [1.2, 0.7, 0.35], transform: T(-1.2, -1.82, 0, 0.6) },   // wall unit, 1.45 m up
      { category: 'storage', dimensions: [0.6, 2.1, 0.6], transform: T(1.8, -1.7, 0, -0.15) },    // tall unit
      { category: 'dishwasher', dimensions: [0.6, 0.85, 0.6], transform: T(-0.3, -1.7, 0, -0.775) },
      { category: 'sofa', dimensions: [2, 0.8, 0.9], transform: T(0, 0.5, 0, -0.8) },
    ],
    ...(extra || {}),
  };
}

test('a scanned room reads its walls, how sure the scanner was, and its fittings up from the floor', () => {
  const plan = G.planFromCapture(kitchen(), 'Kitchen');
  assert.equal(plan.closed, true);
  assert.deepEqual(plan.walls.map((w) => [w.label, w.length_m]), [['A', 5], ['B', 4], ['C', 5], ['D', 4]]);
  assert.equal(plan.floor_m2, 20);
  assert.equal(plan.floor_source, 'walls');
  const base = plan.objects.filter((o) => o.category === 'storage' && o.bottom_m === 0 && o.height_m < 1);
  assert.equal(base.length, 2, 'two base units on the floor');
  assert.equal(plan.objects.find((o) => o.height_m === 0.7).bottom_m, 1.45, 'the wall unit is 1.45 m up');
});

test('one wall taped: the room stretches across that wall, the opposite wall follows, and the floor grows', () => {
  const raw = kitchen();
  const before = G.planFromCapture(raw, 'Kitchen');
  const fixes = G.settleWallFixes(raw, [{ label: 'A', length_m: 5.2 }], []);
  assert.deepEqual(fixes, [{ label: 'A', length_m: 5.2, scanned_m: 5 }], 'the length the scan read is kept with the fix');
  const after = G.planFromCapture(raw, 'Kitchen', { fixes });
  assert.deepEqual(after.walls.map((w) => [w.label, w.length_m, !!w.taped]), [['A', 5.2, true], ['B', 4, false], ['C', 5.2, false], ['D', 4, false]]);
  assert.equal(after.floor_m2, 20.8);
  assert.equal(after.fixes[0].applied, true);
  // The door and window keep their widths.
  const ops = (p) => p.walls.flatMap((w) => w.openings.map((o) => o.kind + ' ' + o.width_m + ' on ' + w.label)).sort();
  assert.deepEqual(ops(after), ops(before));
  // Taping B as well: the room is 5.2 × 4.1.
  const both = G.settleWallFixes(raw, [...fixes, { label: 'B', length_m: 4.1 }], fixes);
  const p2 = G.planFromCapture(raw, 'Kitchen', { fixes: both });
  assert.deepEqual(p2.walls.map((w) => w.length_m), [5.2, 4.1, 5.2, 4.1]);
  assert.equal(p2.floor_m2, 21.32);
});

test('a taped length far from the scan, or on a wall that is not there, is refused', () => {
  assert.throws(() => G.settleWallFixes(kitchen(), [{ label: 'B', length_m: 9 }], []), /too far off/);
  assert.throws(() => G.settleWallFixes(kitchen(), [{ label: 'Q', length_m: 3 }], []), /no wall Q/);
  // A fix for a wall that now reads very differently is skipped, not applied to the wrong wall.
  const plan = G.planFromCapture(kitchen(), 'Kitchen', { fixes: [{ label: 'B', length_m: 3.0, scanned_m: 2.9 }] });
  assert.equal(plan.fixes[0].applied, false);
  assert.equal(plan.walls[1].length_m, 4);
  const check = G.scanCheck({ shape: 'custom', openings: '[]' }, plan);
  assert.ok(check.items.some((i) => i.code === 'stale_fix' && i.wall === 'B'));
});

test('a wall under a sloped ceiling is priced at its real area (iOS 17 outline)', () => {
  const raw = kitchen();
  // Wall at x = 2.5 (it reads as B): 2.4 m at one end, 1.4 m at the other.
  raw.walls[3] = wall(2.5, 0, 4, 90, { polygonCorners: [[-2, -1.2, 0], [2, -1.2, 0], [2, 0.2, 0], [-2, 1.2, 0]] });
  const plan = G.planFromCapture(raw, 'Loft room');
  const b = plan.walls.find((w) => w.label === 'B');
  assert.equal(b.area_m2, 7.6);
  assert.equal(b.sloped, true);
  const row = { shape: 'custom', walls: JSON.stringify(plan.walls), floor_area_override_m2: plan.floor_m2, openings: '[]' };
  const q = G.quantities(row);
  assert.equal(q.wall_gross_m2, 41.2, '5×2.4×2 + 4×2.4 + 7.6');
  assert.ok(G.scanCheck(row, plan).items.some((i) => i.code === 'sloped'));
  // A nonsense outline (bigger than the wall) is ignored.
  raw.walls[3] = wall(2.5, 0, 4, 90, { polygonCorners: [[-9, -9, 0], [9, -9, 0], [9, 9, 0], [-9, 9, 0]] });
  assert.equal(G.planFromCapture(raw, 'x').walls.find((w) => w.label === 'B').area_m2, undefined);
});

test('when the walls leave a gap the scanner\'s own floor reading is used, and the check says where', () => {
  const raw = kitchen({ floors: [{ dimensions: [5, 4, 0], transform: T(0, 0, 0, -1.2), polygonCorners: [[-2.5, -2, 0], [2.5, -2, 0], [2.5, 2, 0], [-2.5, 2, 0]] }] });
  raw.walls[2] = wall(-2.5, 0.9, 2.2, 90);   // the left wall stops short: a 1.8 m gap
  const plan = G.planFromCapture(raw, 'Kitchen');
  assert.equal(plan.closed, false);
  assert.equal(plan.floor_source, 'scanner');
  assert.equal(plan.floor_m2, 20);
  const check = G.scanCheck({ shape: 'custom', openings: JSON.stringify([{ kind: 'door', width_m: 0.9, height_m: 2, wall: 'C', source: 'measured' }]) }, plan);
  assert.equal(check.ok, false);
  const gap = check.items.find((i) => i.code === 'gap');
  assert.ok(gap && gap.wall && /didn't meet between wall/.test(gap.text), JSON.stringify(gap));
  assert.ok(/scanner's own floor reading/.test(gap.text));
});

test('the scan check: low-confidence walls and windows, a missing door, odd heights, a floor that disagrees', () => {
  const raw = kitchen({ floors: [{ polygonCorners: [[0, 0, 0], [6, 0, 0], [6, 0, 4], [0, 0, 4]] }] });
  raw.walls[2] = wall(-2.5, 0, 4, 90, { confidence: 'low' });
  raw.windows[0].confidence = 'low';
  raw.walls[1] = { dimensions: [5, 1.9, 0.1], transform: T(0, 2, 0, -0.25) };   // the front wall reads 1.9 m high
  delete raw.doors;
  const plan = G.planFromCapture(raw, 'Kitchen');
  const check = G.scanCheck({ shape: 'custom', openings: '[]' }, plan);
  const codes = check.items.map((i) => i.code);
  for (const c of ['closed', 'confidence', 'opening_confidence', 'no_door', 'height', 'floor']) assert.ok(codes.includes(c), c + ' in ' + codes.join(','));
  assert.equal(check.items.find((i) => i.code === 'confidence').wall, 'D');
  assert.ok(/24\.0 m²/.test(check.items.find((i) => i.code === 'floor').text));
  // Taping the wall the scanner wasn't sure of settles it.
  const taped = G.planFromCapture(raw, 'Kitchen', { fixes: G.settleWallFixes(raw, [{ label: 'D', length_m: 4.05 }], []) });
  const after = G.scanCheck({ shape: 'custom', openings: '[]' }, taped).items.map((i) => i.code);
  assert.ok(!after.includes('confidence') && after.includes('taped'), after.join(','));
  // A tidy scan passes.
  const good = G.scanCheck({ shape: 'custom', openings: JSON.stringify([{ kind: 'door', width_m: 0.9, height_m: 2 }]) }, G.planFromCapture(kitchen(), 'Kitchen'));
  assert.equal(good.ok, true);
});

test('what the scanner saw becomes kitchen runs, a bath with its size and furniture to move — and MAX is told', () => {
  const plan = G.planFromCapture(kitchen(), 'Kitchen');
  const fit = G.fittingsOf(plan, { room_type: 'Kitchen' });
  assert.deepEqual([fit.kitchen.base_units, fit.kitchen.base_run_m, fit.kitchen.wall_units, fit.kitchen.wall_run_m, fit.kitchen.tall_units], [2, 1.8, 1, 1.2, 1]);
  assert.ok(/worktop about 1\.8 m/.test(fit.lines[0]), fit.lines[0]);
  assert.ok(fit.lines.some((l) => /Furniture to move or protect: 1 sofa/.test(l)));
  // A bathroom: the bath with its size, the toilet; no kitchen.
  const bath = { walls: kitchen().walls, objects: [{ category: 'bathtub', dimensions: [1.7, 0.55, 0.75], transform: T(1, 1, 0, -0.925) }, { category: 'toilet', dimensions: [0.4, 0.8, 0.65], transform: T(-1, 1, 0, -0.8) }, { category: 'sink', dimensions: [0.6, 0.85, 0.45], transform: T(0, 1.7, 0, -0.775) }] };
  const bfit = G.fittingsOf(G.planFromCapture(bath, 'Bathroom'), { room_type: 'Bathroom' });
  assert.equal(bfit.kitchen, null);
  assert.ok(bfit.lines.includes('Bath: 1.70 × 0.75 m.'), bfit.lines.join(' | '));
  // The pricing description carries the runs and drops the scanner's bare counts.
  const row = { name: 'Kitchen', room_type: 'Kitchen', shape: 'custom', dims_source: 'measured', capture: JSON.stringify(kitchen()), walls: JSON.stringify(plan.walls), floor_area_override_m2: 20, openings: '[]', features: JSON.stringify([{ item: 'storage', count: 4, source: 'measured', notes: 'seen by the scanner' }, { item: 'Double socket', count: 3, source: 'user' }]) };
  const text = G.describeForPricing(row, G.quantities(row), null);
  assert.ok(/SEEN BY THE LIDAR SCANNER/.test(text) && /Kitchen: about 1\.8 m of base units/.test(text), text);
  assert.ok(/3 × Double socket/.test(text) && !/4 × storage/.test(text), text);
});

test('rooms scanned in one go land side by side on one floor plan, taped walls and all', () => {
  const dining = { walls: [wall(4, -2, 3, 0), wall(4, 2, 3, 0), wall(2.5, 0, 4, 90), wall(5.5, 0, 4, 90)], doors: [{ dimensions: [0.9, 2, 0.1], transform: T(2.5, 1, 90) }] };
  const fp = G.floorPlanOf([{ id: 'k', name: 'Kitchen', capture: JSON.stringify(kitchen()) }, { id: 'd', name: 'Dining', capture: JSON.stringify(dining) }]);
  assert.deepEqual(fp.bounds, { w: 8, h: 4 });
  assert.deepEqual(fp.rooms.map((r) => [r.id, r.floor_m2, Math.round(r.centroid.x * 10) / 10]), [['k', 20, 2.5], ['d', 12, 6.5]]);
  assert.equal(fp.floor_m2, 32);
  // Turned as a whole: the same rooms scanned from a phone held at 30°.
  const turn = (c) => G.rotateCapture(c, Math.PI / 6);
  const fp2 = G.floorPlanOf([{ id: 'k', name: 'Kitchen', capture: JSON.stringify(turn(kitchen())) }, { id: 'd', name: 'Dining', capture: JSON.stringify(turn(dining)) }]);
  assert.deepEqual(fp2.rooms.map((r) => r.floor_m2), [20, 12]);
  assert.ok(Math.abs(fp2.bounds.w - 8) < 0.01 && Math.abs(fp2.bounds.h - 4) < 0.01, JSON.stringify(fp2.bounds));
  // A room taped bigger on its own page is bigger on the floor too.
  const fixes = G.settleWallFixes(kitchen(), [{ label: 'B', length_m: 4.2 }], []);
  const fp3 = G.floorPlanOf([{ id: 'k', name: 'Kitchen', capture: JSON.stringify(kitchen()), wall_fixes: JSON.stringify(fixes) }, { id: 'd', name: 'Dining', capture: JSON.stringify(dining) }]);
  assert.equal(fp3.rooms[0].floor_m2, 21);
  // One room is not a floor.
  assert.equal(G.floorPlanOf([{ id: 'k', name: 'Kitchen', capture: JSON.stringify(kitchen()) }]), null);
});
