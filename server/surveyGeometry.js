// ═══════════════════════════════════════════════════════════════════════════════
// ROOM SURVEYS — server/surveyGeometry.js
//
// The arithmetic behind a surveyed room: the quantities a trade prices from,
// worked out deterministically from what the builder (or the AI, or a LiDAR
// capture) recorded. Pure functions, no database, no model — the same maths
// runs on the client for the live preview (src/utils/surveyGeometry.js), so
// keep the two in step.
//
// Shapes
//   rectangular  length × width
//   l_shape      a length × width rectangle with a notch_length × notch_width
//                corner cut out — the perimeter is the same as the bounding
//                rectangle, the floor area is less the notch
//   custom       a list of walls (lengths) and a stated floor area, which is
//                what a LiDAR capture gives
//
// Openings deduct from the wall area; doors also shorten the skirting run.
// ═══════════════════════════════════════════════════════════════════════════════

const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const r2 = (n) => Math.round(num(n) * 100) / 100;
const r1 = (n) => Math.round(num(n) * 10) / 10;

const DEFAULT_HEIGHT = 2.4;
// A scanned room can have a dozen or more wall segments (bays, chimney
// breasts, boxed-in pipes), so the letters run the whole alphabet.
const WALL_LABELS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

function parseJson(v, fallback) {
  if (v == null || v === '') return fallback;
  if (typeof v !== 'string') return v;
  try { const x = JSON.parse(v); return x == null ? fallback : x; } catch (e) { return fallback; }
}

// The walls of the room as a list of { label, length_m, height_m }, derived
// from the shape unless the room carries its own (custom / LiDAR).
function wallsOf(room) {
  const H = num(room.height_m) || DEFAULT_HEIGHT;
  const L = num(room.length_m); const W = num(room.width_m);
  const shape = room.shape || 'rectangular';
  if (shape === 'custom') {
    const own = parseJson(room.walls, []);
    // A wall under a sloped ceiling carries its measured area (iOS 17 scans).
    return (Array.isArray(own) ? own : []).filter((w) => num(w.length_m) > 0).map((w, i) => ({
      label: w.label || WALL_LABELS[i] || String(i + 1), length_m: r2(w.length_m), height_m: r2(num(w.height_m) || H),
      ...(num(w.area_m2) > 0 ? { area_m2: r2(w.area_m2) } : {}), ...(w.sloped ? { sloped: true } : {}), ...(w.taped ? { taped: true } : {}),
    }));
  }
  if (L <= 0 || W <= 0) return [];
  if (shape === 'l_shape') {
    const a = Math.min(num(room.notch_length_m), L * 0.95);
    const b = Math.min(num(room.notch_width_m), W * 0.95);
    if (a > 0 && b > 0) {
      // Walking clockwise from the top-left: top (full length), right (down to
      // the notch), notch step in, notch step down, bottom (what's left), left.
      return [
        { label: 'A', length_m: r2(L), height_m: H },
        { label: 'B', length_m: r2(W - b), height_m: H },
        { label: 'C', length_m: r2(a), height_m: H },
        { label: 'D', length_m: r2(b), height_m: H },
        { label: 'E', length_m: r2(L - a), height_m: H },
        { label: 'F', length_m: r2(W), height_m: H },
      ];
    }
  }
  return [
    { label: 'A', length_m: r2(L), height_m: H },
    { label: 'B', length_m: r2(W), height_m: H },
    { label: 'C', length_m: r2(L), height_m: H },
    { label: 'D', length_m: r2(W), height_m: H },
  ];
}

function floorAreaOf(room, walls) {
  const shape = room.shape || 'rectangular';
  const override = num(room.floor_area_override_m2);
  if (shape === 'custom') return override > 0 ? override : 0;
  const L = num(room.length_m); const W = num(room.width_m);
  if (L <= 0 || W <= 0) return override > 0 ? override : 0;
  let area = L * W;
  if (shape === 'l_shape') {
    const a = Math.min(num(room.notch_length_m), L * 0.95);
    const b = Math.min(num(room.notch_width_m), W * 0.95);
    if (a > 0 && b > 0) area -= a * b;
  }
  return area;
}

// Normalise an openings list: kind, size, count, which wall.
// A door can be a pair (leaves: 2) and glazed; a scanned one keeps which of
// the scan's doors or windows it is (ref) and what the scanner called it.
function openingsOf(room) {
  const list = parseJson(room.openings, []);
  return (Array.isArray(list) ? list : []).map((o, i) => openingExtras(o, {
    id: o.id || 'op' + (i + 1),
    kind: ['door', 'window', 'opening'].includes(o.kind) ? o.kind : 'opening',
    width_m: r2(num(o.width_m)),
    height_m: r2(num(o.height_m)),
    count: Math.max(1, Math.round(num(o.count) || 1)),
    wall: o.wall || null,
    notes: o.notes || '',
    source: o.source || 'user',
  })).filter((o) => o.width_m > 0 && o.height_m > 0);
}
function openingExtras(o, out) {
  if (!o || typeof o !== 'object') return out;
  if (out.kind === 'door' && num(o.leaves) === 2) out.leaves = 2;
  if (out.kind === 'door' && o.glazed === true) out.glazed = true;
  if (typeof o.ref === 'string' && /^[dwo]\d{1,3}(\+[dwo]\d{1,3})?$/.test(o.ref)) out.ref = o.ref;
  if (['door', 'window', 'opening'].includes(o.scanned) && o.scanned !== out.kind) out.scanned = o.scanned;
  return out;
}
const lowerFirst = (t) => t.charAt(0).toLowerCase() + t.slice(1);
// What an opening is, in words: "Glazed double doors", "Window"…
function openingName(o) {
  if (!o || o.kind === 'window') return 'Window';
  if (o.kind !== 'door') return 'Opening';
  if (o.leaves === 2 && o.glazed) return num(o.width_m) >= 2.2 ? 'Glazed doors (bifold or patio)' : 'Glazed double doors (French or patio)';
  if (o.leaves === 2) return 'Double doors';
  return o.glazed ? 'Glazed door' : 'Door';
}
// The builder's own corrections of the scan's doors and windows, stamped on
// the scan (_as) so every drawing of it shows the room as the builder says.
function withOpeningEdits(capture, openings) {
  const flat = flatCapture(capture);
  const list = (Array.isArray(openings) ? openings : parseJson(openings, []) || []).filter((o) => o && typeof o.ref === 'string');
  if (!flat || !list.length) return flat;
  const lists = { d: 'doors', w: 'windows', o: 'openings' };
  const out = { ...flat };
  for (const o of list) {
    const as = { kind: ['door', 'window', 'opening'].includes(o.kind) ? o.kind : 'opening', leaves: num(o.leaves) === 2 ? 2 : 1, glazed: o.glazed === true };
    for (const ref of o.ref.split('+')) {
      const key = lists[ref[0]]; const i = parseInt(ref.slice(1), 10);
      if (!key || !Array.isArray(out[key]) || !out[key][i]) continue;
      if (out[key] === flat[key]) out[key] = flat[key].slice();
      out[key][i] = { ...out[key][i], _as: as };
    }
  }
  return out;
}

// Everything a trade prices from, from one room row (JSON columns as stored).
function quantities(room) {
  const H = num(room.height_m) || DEFAULT_HEIGHT;
  const walls = wallsOf(room);
  const openings = openingsOf(room);
  const perimeter = walls.reduce((s, w) => s + w.length_m, 0);
  const floor = floorAreaOf(room, walls);
  const wallGross = walls.reduce((s, w) => s + (num(w.area_m2) > 0 ? num(w.area_m2) : w.length_m * (num(w.height_m) || H)), 0);
  const openingsArea = openings.reduce((s, o) => s + o.width_m * o.height_m * o.count, 0);
  const doorWidths = openings.filter((o) => o.kind !== 'window').reduce((s, o) => s + o.width_m * o.count, 0);
  const doors = openings.filter((o) => o.kind === 'door').reduce((s, o) => s + o.count, 0);
  const windows = openings.filter((o) => o.kind === 'window').reduce((s, o) => s + o.count, 0);
  const doubleDoors = openings.filter((o) => o.kind === 'door' && o.leaves === 2).reduce((s, o) => s + o.count, 0);
  const glazedDoors = openings.filter((o) => o.kind === 'door' && o.glazed).reduce((s, o) => s + o.count, 0);
  const plainOpenings = openings.filter((o) => o.kind === 'opening').reduce((s, o) => s + o.count, 0);
  const windowArea = openings.filter((o) => o.kind === 'window').reduce((s, o) => s + o.width_m * o.height_m * o.count, 0);
  const complete = floor > 0 && perimeter > 0;
  return {
    complete,
    height_m: r2(H),
    floor_m2: r2(floor),
    ceiling_m2: r2(floor),
    perimeter_m: r2(perimeter),
    wall_gross_m2: r2(wallGross),
    openings_m2: r2(openingsArea),
    wall_net_m2: r2(Math.max(0, wallGross - openingsArea)),
    skirting_m: r2(Math.max(0, perimeter - doorWidths)),
    coving_m: r2(perimeter),
    volume_m3: r2(floor * H),
    window_m2: r2(windowArea),
    doors, windows, openings: plainOpenings,
    double_doors: doubleDoors, glazed_doors: glazedDoors,
    walls,
    wall_count: walls.length,
  };
}

// Where each opening sits on the plan, for the sketch: openings are spread
// evenly along their wall (or, unassigned, along the walls in turn). Returns
// [{ opening, wall, from, to }] with from/to as fractions along the wall.
function layoutOpenings(room) {
  const walls = wallsOf(room);
  const openings = openingsOf(room);
  if (!walls.length) return [];
  const byWall = new Map(walls.map((w) => [w.label, []]));
  const used = (label) => byWall.get(label).reduce((s, o) => s + o.width_m, 0);
  // Assigned openings first, so the unassigned ones can find the emptiest wall.
  const assigned = openings.filter((o) => o.wall && byWall.has(o.wall));
  const loose = openings.filter((o) => !(o.wall && byWall.has(o.wall)));
  for (const o of assigned) for (let c = 0; c < o.count; c++) byWall.get(o.wall).push(o);
  for (const o of loose) {
    for (let c = 0; c < o.count; c++) {
      // The wall with the most free run takes it.
      let best = walls[0]; let bestFree = -Infinity;
      for (const w of walls) { const free = w.length_m - used(w.label); if (free > bestFree) { bestFree = free; best = w; } }
      byWall.get(best.label).push(o);
    }
  }
  const out = [];
  for (const w of walls) {
    const list = byWall.get(w.label);
    if (!list.length) continue;
    const total = list.reduce((s, o) => s + o.width_m, 0);
    const gap = Math.max(0, w.length_m - total) / (list.length + 1);
    let cursor = gap;
    for (const o of list) {
      const from = Math.max(0, Math.min(1, cursor / w.length_m));
      const to = Math.max(from, Math.min(1, (cursor + o.width_m) / w.length_m));
      out.push({ opening: o, wall: w.label, from, to });
      cursor += o.width_m + gap;
    }
  }
  return out;
}

// The polygon of the room in plan (metres, origin top-left, y down) and the
// wall segments with their labels — what the sketches draw from.
function outlineOf(room) {
  const L = num(room.length_m); const W = num(room.width_m);
  const shape = room.shape || 'rectangular';
  if (shape === 'custom' || L <= 0 || W <= 0) return null;
  if (shape === 'l_shape') {
    const a = Math.min(num(room.notch_length_m), L * 0.95);
    const b = Math.min(num(room.notch_width_m), W * 0.95);
    if (a > 0 && b > 0) {
      // Notch cut from the bottom-right corner.
      const pts = [{ x: 0, y: 0 }, { x: L, y: 0 }, { x: L, y: W - b }, { x: L - a, y: W - b }, { x: L - a, y: W }, { x: 0, y: W }];
      return { points: pts, bounds: { w: L, h: W } };
    }
  }
  return { points: [{ x: 0, y: 0 }, { x: L, y: 0 }, { x: L, y: W }, { x: 0, y: W }], bounds: { w: L, h: W } };
}

// ── A measured room's plan, from its LiDAR capture ───────────────────────────
// floorPlanGeometry turns the capture into wall segments with the doors and
// windows placed on the walls the scanner saw them in. This puts that into
// plan coordinates (metres, x to the right, y down the page, origin at the
// top-left of the scan) so the sketch, the 3D view and the PDF can draw it
// the same way they draw a typed rectangle.
// A capture may wrap its surfaces (Polycam / magicplan exports nest them).
function flatCapture(capture) {
  if (!capture || typeof capture !== 'object') return null;
  if (Array.isArray(capture.walls)) return capture;
  const inner = capture.capturedRoom || capture.room;
  return inner && typeof inner === 'object' && Array.isArray(inner.walls) ? inner : capture;
}

// Rotate a RoomPlan 4×4 transform (16 numbers, column-major) about the
// vertical axis by phi radians: x' = cos·x + sin·z, z' = −sin·x + cos·z.
function rotateTransform(m, phi) {
  const c = Math.cos(phi); const s = Math.sin(phi);
  const out = m.slice();
  for (let col = 0; col < 4; col++) {
    const x = num(m[col * 4]); const z = num(m[col * 4 + 2]);
    out[col * 4] = c * x + s * z;
    out[col * 4 + 2] = -s * x + c * z;
  }
  return out;
}

// Turn every surface of a capture about the vertical axis (see rotateTransform).
function rotateCapture(capture, angle) {
  if (!capture || !angle) return capture;
  const rot = (list) => (Array.isArray(list) ? list.map((s) => (s && Array.isArray(s.transform) && s.transform.length >= 16 ? { ...s, transform: rotateTransform(s.transform, angle) } : s)) : list);
  return { ...capture, walls: rot(capture.walls), doors: rot(capture.doors), windows: rot(capture.windows), openings: rot(capture.openings), objects: rot(capture.objects), floors: rot(capture.floors) };
}

// ── Squaring a scan up ───────────────────────────────────────────────────────
// A RoomPlan capture is in whatever frame the phone had when the scan began,
// so a plain rectangular room usually arrives tilted. Rotate the whole capture
// about the vertical axis so its longest wall runs left to right along the
// top, and every scan reads like a drawing. The stored capture is left as the
// phone sent it; this is applied on the way out, so it is always the same.
// alignAngle is the turn; alignCapture applies it.
function alignAngle(raw) {
  const capture = flatCapture(raw);
  if (!capture) return 0;
  const FP = require('./floorPlanGeometry');
  const walls = FP.segmentsOf(capture.walls);
  if (!walls.length) return 0;
  const longest = walls.reduce((best, w) => (w.width > best.width ? w : best), walls[0]);
  const phi = Math.atan2(longest.b.z - longest.a.z, longest.b.x - longest.a.x);
  // Which way up: the wall with the door at the bottom, the way a plan is
  // drawn with the way in nearest the reader; with no door, the longest wall
  // along the top. Only a door the scanner itself saw counts (not glass read
  // as a glazed door, nor a builder's correction), so the walls keep their
  // letters whatever the doors are later read or corrected as.
  try {
    const plan = FP.planOf(rotateCapture(capture, phi), 'x');
    const mid = (w) => (w.a.z + w.b.z) / 2;
    const doorWall = plan.walls.find((w) => (w.openings || []).some((o) => (o.scanned || o.kind) === 'door'));
    const lw = plan.walls.reduce((best, w) => (w.width > best.width ? w : best), plan.walls[0]);
    const flip = doorWall ? mid(doorWall) < plan.centroid.z : mid(lw) > plan.centroid.z;
    if (flip) return phi + Math.PI;
  } catch (e) { /* keep the first turn */ }
  return phi;
}
function alignCapture(raw) {
  const capture = flatCapture(raw);
  if (!capture) return raw;
  return rotateCapture(capture, alignAngle(capture));
}

// ── Area of a polygon in space ───────────────────────────────────────────────
// Newell's method: half the length of the summed cross products. It gives the
// same answer in any frame, so it does not matter whether RoomPlan's corners
// (iOS 17's polygonCorners) are in the wall's own frame or the room's.
function point3(p) {
  if (Array.isArray(p)) return { x: num(p[0]), y: num(p[1]), z: num(p[2]) };
  if (p && typeof p === 'object') return { x: num(p.x), y: num(p.y), z: num(p.z) };
  return null;
}
function polygonArea3D(list) {
  const pts = (Array.isArray(list) ? list : []).map(point3).filter(Boolean);
  if (pts.length < 3) return 0;
  let nx = 0; let ny = 0; let nz = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]; const q = pts[(i + 1) % pts.length];
    nx += p.y * q.z - p.z * q.y; ny += p.z * q.x - p.x * q.z; nz += p.x * q.y - p.y * q.x;
  }
  return Math.hypot(nx, ny, nz) / 2;
}

// ── One wall checked with a tape ─────────────────────────────────────────────
// The builder tapes a wall the scanner got a little wrong. Rather than unlock
// the whole room, the room is stretched (or shrunk) across that one wall: every
// point past the wall's midpoint slides along the wall's direction by the
// difference, so the wall comes out at the taped length, the wall opposite it
// in a rectangle follows (as it must), and the doors, windows and furniture
// beyond the midpoint move with the walls they sit in. Done on the squared-up
// capture, so the sketch, the 3D view, the quantities and the PDF all agree.
function rotateAxes(m, phi) {
  const out = rotateTransform(m, phi);
  out[12] = m[12]; out[13] = m[13]; out[14] = m[14];
  return out;
}
function stretchCapture(capture, a, b, delta) {
  const FP = require('./floorPlanGeometry');
  const L = Math.hypot(b.x - a.x, b.z - a.z);
  if (L < 0.05 || Math.abs(delta) < 0.003) return capture;
  const dx = (b.x - a.x) / L; const dz = (b.z - a.z) / L;
  const beyond = (p) => (p.x - a.x) * dx + (p.z - a.z) * dz > L / 2;
  const move = (p) => (beyond(p) ? { x: p.x + dx * delta, z: p.z + dz * delta } : p);
  const placed = (m, c) => { const out = m.slice(); out[12] = c.x; out[14] = c.z; return out; };
  const slide = (s) => {
    const seg = s && FP.segmentOf(s);
    if (!seg) return s;
    const c = move(seg.centre);
    return c === seg.centre ? s : { ...s, transform: placed(s.transform, c) };
  };
  const stretch = (s) => {
    const seg = s && FP.segmentOf(s);
    if (!seg) return s;
    const a2 = move(seg.a); const b2 = move(seg.b);
    if (a2 === seg.a && b2 === seg.b) return s;
    if (a2 !== seg.a && b2 !== seg.b) return slide(s);
    const w2 = Math.hypot(b2.x - a2.x, b2.z - a2.z);
    if (w2 < 0.02) return s;
    let m = s.transform;
    const ang0 = Math.atan2(seg.b.z - seg.a.z, seg.b.x - seg.a.x);
    const ang1 = Math.atan2(b2.z - a2.z, b2.x - a2.x);
    if (Math.abs(ang1 - ang0) > 1e-7) m = rotateAxes(m, ang0 - ang1);
    m = placed(m, { x: (a2.x + b2.x) / 2, z: (a2.z + b2.z) / 2 });
    const dims = (s.dimensions || s.dimension || s.size).slice();
    dims[0] = w2;
    return { ...s, dimensions: dims, transform: m, areaScale: (num(s.areaScale) || 1) * (w2 / seg.width) };
  };
  const all = (list, fn) => (Array.isArray(list) ? list.map(fn) : list);
  return { ...capture, walls: all(capture.walls, stretch), doors: all(capture.doors, slide), windows: all(capture.windows, slide), openings: all(capture.openings, slide), objects: all(capture.objects, slide) };
}

// The wall fixes as stored: [{ label, length_m, scanned_m }] in the order typed.
function wallFixList(v) {
  const list = parseJson(v, []);
  const out = [];
  for (const f of Array.isArray(list) ? list : []) {
    const label = String((f && f.label) || '').toUpperCase();
    const length = num(f && f.length_m);
    if (!WALL_LABELS.includes(label) || !(length >= 0.1 && length <= 60)) continue;
    const at = out.findIndex((x) => x.label === label);
    const fix = { label, length_m: r2(length), scanned_m: num(f.scanned_m) > 0 ? r2(f.scanned_m) : null };
    if (at >= 0) out[at] = fix; else out.push(fix);
  }
  return out;
}

// The walls of a squared-up capture with their letters, in the room's frame.
function letteredWalls(aligned) {
  const FP = require('./floorPlanGeometry');
  const plan = FP.planOf(aligned, 'x');
  return chainWalls(plan.walls).outline.map((w, i) => ({ label: WALL_LABELS[i] || String(i + 1), a: w.a, b: w.b, width: w.width }));
}

// The capture as every drawing and quantity reads it: squared up, then each
// taped wall applied in turn. A fix whose wall now reads very differently
// from when it was taped (the scan was read differently since, so the letters
// moved) is skipped and reported, not applied to the wrong wall.
function prepareCapture(raw, fixes) {
  const capture = flatCapture(raw);
  if (!capture) return null;
  const FP = require('./floorPlanGeometry');
  const angle = alignAngle(capture);
  let aligned = rotateCapture(capture, angle);
  const applied = [];
  for (const fix of wallFixList(fixes)) {
    let walls = [];
    try { walls = letteredWalls(aligned); } catch (e) { walls = []; }
    const w = walls.find((x) => x.label === fix.label);
    if (!w) { applied.push({ ...fix, applied: false, read_m: null }); continue; }
    const was = fix.scanned_m || w.width;
    if (Math.abs(w.width - was) > Math.max(0.3, 0.1 * was)) { applied.push({ ...fix, applied: false, read_m: r2(w.width) }); continue; }
    const before = FP.polygonArea(FP.segmentsOf(aligned.walls));
    aligned = stretchCapture(aligned, w.a, w.b, fix.length_m - w.width);
    const after = FP.polygonArea(FP.segmentsOf(aligned.walls));
    if (before > 0 && after > 0) aligned = { ...aligned, floorScale: (num(aligned.floorScale) || 1) * (after / before) };
    applied.push({ ...fix, applied: true, read_m: r2(w.width) });
  }
  return { capture: aligned, angle, fixes: applied };
}

// Settle a new list of fixes against the scan: each new or changed fix
// records the length the plan showed when it was typed (scanned_m), so a later
// re-reading of the scan can tell whether the letter still means that wall.
function settleWallFixes(raw, incoming, previous) {
  const before = wallFixList(previous);
  const settled = [];
  for (const fix of wallFixList(incoming)) {
    const same = before.find((x) => x.label === fix.label && Math.abs(x.length_m - fix.length_m) < 0.005);
    if (same && same.scanned_m) { settled.push(same); continue; }
    let shown = null;
    try {
      const prepared = prepareCapture(raw, settled);
      const w = prepared ? letteredWalls(prepared.capture).find((x) => x.label === fix.label) : null;
      shown = w ? r2(w.width) : null;
    } catch (e) { shown = null; }
    if (shown == null) throw Object.assign(new Error('There is no wall ' + fix.label + ' in this scan.'), { status: 400 });
    if (fix.length_m < shown * 0.5 || fix.length_m > shown * 2) throw Object.assign(new Error('Wall ' + fix.label + ' scanned at ' + shown.toFixed(2) + ' m — ' + fix.length_m.toFixed(2) + ' m is too far off. Check you have the right wall letter.'), { status: 400 });
    settled.push({ ...fix, scanned_m: shown });
  }
  return settled;
}

// The walls in the order you would walk them clockwise from the top wall, each
// pointing the way of the walk, so the letters read A, B, C… round the room
// like a typed rectangle does. Openings keep their place when a wall is turned.
// Which walls are round the room, and which the scanner saw inside it, is
// floorPlanGeometry.traceOutline's call; this only picks where to start.
function chainWalls(walls) {
  if (!walls.length) return { outline: [], interior: [], points: [], closed: false };
  const FP = require('./floorPlanGeometry');
  const flip = (w) => ({ ...w, a: w.b, b: w.a, openings: (w.openings || []).map((o) => ({ ...o, from: 1 - o.to, to: 1 - o.from })).sort((p, q) => p.from - q.from) });
  const trace = FP.traceOutline(walls);
  let cycle = trace.order.map((o) => (o.reversed ? flip(walls[o.index]) : walls[o.index]));
  let points = trace.points.slice();
  if (!cycle.length) return { outline: [], interior: [], points: [], closed: false };
  // Start at the top: the highest wall that runs roughly left to right
  // (within 20°), the longest of those if several share the top — and walk
  // clockwise, so that wall reads left to right.
  const mid = (w) => (w.a.z + w.b.z) / 2;
  const level = (w) => Math.abs(w.b.z - w.a.z) <= 0.364 * Math.abs(w.b.x - w.a.x);
  const pool = cycle.some(level) ? cycle.filter(level) : cycle;
  let start = pool[0];
  for (const w of pool) if (mid(w) < mid(start) - 0.05 || (Math.abs(mid(w) - mid(start)) <= 0.05 && w.width > start.width)) start = w;
  let k = cycle.indexOf(start);
  if (start.a.x > start.b.x && trace.closed) {
    // Walking the other way round: reverse the cycle and every wall in it.
    cycle = cycle.slice().reverse().map(flip);
    points = points.slice().reverse();
    // Reversed, the corner before each wall is the wall's new a-end: rotate the
    // corners one step so points[i] is still where cycle[i] starts.
    points.unshift(points.pop());
    k = cycle.indexOf(cycle.find((w) => w.a === start.b && w.b === start.a) || cycle[0]);
  } else if (start.a.x > start.b.x) {
    cycle[k] = flip(start);
  }
  const outline = cycle.slice(k).concat(cycle.slice(0, k));
  const corners = trace.closed ? points.slice(k).concat(points.slice(0, k)) : outline.map((w) => w.a);
  return { outline, interior: trace.interior.map((i) => walls[i]), points: corners, closed: trace.closed };
}

// A wall's true area from its outline (iOS 17 scans), when that is a sensible
// reading: a wall under a sloped ceiling is less than length × height. Null
// when there is no outline, or it reads as nonsense, so length × height stands.
function wallAreaOf(w, height) {
  if (!w.polygon) return null;
  const full = w.width * height;
  const area = polygonArea3D(w.polygon) * (w.areaScale || 1);
  if (!(area > 0.05) || full <= 0 || area > full * 1.05 || area < full * 0.3) return null;
  return area;
}
// iOS 17 scans carry the floor's own outline: its area, scaled by any taped
// wall the same way the walls' outline was.
function scannerFloorOf(capture) {
  const floors = Array.isArray(capture.floors) ? capture.floors : [];
  const area = floors.reduce((s, f) => s + polygonArea3D(f && f.polygonCorners), 0);
  return area > 0 ? area * (num(capture.floorScale) || 1) : 0;
}
// What the scanner called the room (iOS 17): kitchen, bathroom, bedroom…
const SECTION_TYPES = { kitchen: 'Kitchen', bathroom: 'Bathroom', bedroom: 'Bedroom', livingRoom: 'Living room', dining: 'Dining room' };
function sectionOf(capture) {
  const list = Array.isArray(capture.sections) ? capture.sections : [];
  const found = list.map((s) => String((s && s.label) || '')).find((l) => SECTION_TYPES[l]);
  return found || null;
}

// opts.fixes: the room's taped walls (wall_fixes), applied before drawing.
// What the plan read an opening as, beyond door/window: a pair, glazed, the
// scan's own name for it when that was different (a window read as glazed
// doors), how high its sill is, and which of the scan's openings it is.
function openingDetail(o) {
  return {
    ...(o.leaves === 2 ? { leaves: 2 } : {}),
    ...(o.glazed ? { glazed: true } : {}),
    ...(o.scanned && o.scanned !== o.kind ? { scanned: o.scanned } : {}),
    ...(o.edited ? { edited: true } : {}),
    ...(o.sill != null && o.kind === 'window' ? { sill_m: r2(o.sill) } : {}),
    ...(o.ref ? { ref: o.ref } : {}),
  };
}

// opts.openings: the room's stored openings, so a door or window the builder
// has corrected is drawn as they say.
function planFromCapture(raw, name, opts) {
  const capture = opts && opts.openings ? withOpeningEdits(raw, opts.openings) : flatCapture(raw);
  if (!capture) return null;
  const FP = require('./floorPlanGeometry');
  let prepared; let plan;
  try { prepared = prepareCapture(capture, opts && opts.fixes); plan = FP.planOf(prepared.capture, name || 'Room'); } catch (e) { return null; }
  if (!plan || !plan.walls.length) return null;
  const aligned = prepared.capture;
  const ox = plan.bounds.minX; const oz = plan.bounds.minZ;
  const P = (p) => ({ x: Math.round((p.x - ox) * 1000) / 1000, y: Math.round((p.z - oz) * 1000) / 1000 });
  const chain = chainWalls(plan.walls);
  const taped = new Set(prepared.fixes.filter((f) => f.applied).map((f) => f.label));
  const wallOut = (w, i) => {
    const label = i == null ? null : WALL_LABELS[i] || String(i + 1);
    const height = w.height || plan.height || DEFAULT_HEIGHT;
    const area = wallAreaOf(w, height);
    return {
      label, a: P(w.a), b: P(w.b),
      length_m: r2(w.width), height_m: r2(height), thickness_m: r2(w.thickness || 0.1),
      ...(area != null ? { area_m2: r2(area), sloped: area < w.width * height * 0.93 } : {}),
      ...(w.confidence ? { confidence: w.confidence } : {}),
      ...(label && taped.has(label) ? { taped: true } : {}),
      openings: (w.openings || []).map((o) => ({ kind: o.kind, from: Math.round(o.from * 1000) / 1000, to: Math.round(o.to * 1000) / 1000, width_m: r2(o.width), height_m: r2(o.height), ...(o.confidence ? { confidence: o.confidence } : {}), ...openingDetail(o) })),
    };
  };
  const walls = chain.outline.map(wallOut);
  // Walls the scanner saw inside the room (a wardrobe front, a partition, a
  // stub): drawn faintly, not part of the outline, not counted as wall area.
  const interior = chain.interior.map((w) => wallOut(w, null));
  const outline = chain.points.map(P);
  // Where the walls failed to meet: the widest step from one wall's end to the
  // next wall's start, so the scan check can say which corner to rescan.
  let gap = null;
  if (!chain.closed && chain.outline.length > 1) {
    for (let i = 0; i < chain.outline.length; i++) {
      const p = chain.outline[i].b; const q = chain.outline[(i + 1) % chain.outline.length].a;
      const d = Math.hypot(p.x - q.x, p.z - q.z);
      if (!gap || d > gap.m) gap = { after: walls[i].label, before: walls[(i + 1) % walls.length].label, m: r2(d) };
    }
  }
  // The floor is the outline's own area when it closed. When the scan left a
  // gap, the scanner's own floor reading (iOS 17) if it has one, otherwise
  // the geometry module's best effort.
  const shoelace = (pts) => { let s2 = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i]; const q = pts[(i + 1) % pts.length]; s2 += p.x * q.y - q.x * p.y; } return Math.abs(s2) / 2; };
  const scannerFloor = scannerFloorOf(aligned);
  let floorArea; let floorSource;
  if (chain.closed && outline.length >= 3) { floorArea = shoelace(outline); floorSource = 'walls'; }
  else if (scannerFloor > 0.5) { floorArea = scannerFloor; floorSource = 'scanner'; }
  else { floorArea = plan.floorArea; floorSource = 'estimate'; }
  const perimeter = walls.reduce((s2, w) => s2 + w.length_m, 0);
  // The floor's level, from the foot of the walls (the middle one, so a stub
  // floating in the scan doesn't decide it): objects are measured up from it,
  // which is how a base unit is told from a wall unit.
  const feet = plan.walls.map((w) => num(w.y) - w.height / 2).filter(Number.isFinite).sort((p, q) => p - q);
  const floorY = feet.length && plan.walls.some((w) => w.y != null) ? feet[Math.floor(feet.length / 2)] : null;
  const objects = (Array.isArray(aligned.objects) ? aligned.objects : []).map((o) => {
    const seg = FP.segmentOf(o);
    if (!seg) return null;
    const dims = o.dimensions || [];
    const depth = num(dims[2]) || 0.4;
    const height = num(dims[1]) || 0.75;
    return {
      category: String(o.category || 'object').replace(/([A-Z])/g, ' $1').trim().toLowerCase(),
      centre: P(seg.centre), corners: FP.footprint(seg, depth).map(P),
      width_m: r2(seg.width), depth_m: r2(depth), height_m: r2(height),
      bottom_m: floorY == null || seg.y == null ? null : r2(Math.max(0, seg.y - height / 2 - floorY)),
      ...(seg.confidence ? { confidence: seg.confidence } : {}),
    };
  }).filter(Boolean);
  return {
    walls, interior, outline, closed: chain.closed, gap, centroid: outline.length >= 3 ? polygonCentroid(outline) : P(plan.centroid),
    bounds: { w: r2(plan.bounds.maxX - ox), h: r2(plan.bounds.maxZ - oz) }, objects,
    floor_m2: r2(floorArea), floor_source: floorSource, scanner_floor_m2: scannerFloor > 0 ? r2(scannerFloor) : null,
    perimeter_m: r2(perimeter), height_m: r2(plan.height || DEFAULT_HEIGHT),
    fixes: prepared.fixes, section: sectionOf(capture),
  };
}

// ── Several rooms scanned in one go (one floor) ──────────────────────────────
// Rooms scanned one after another in the same AR session share the phone's
// frame, so they can be laid out on one plan where they really are. Each
// room is first read the way it is on its own page (its taped walls applied),
// then the whole floor is turned once, by its longest wall, and placed from a
// shared corner. rooms: [{ id, name, capture, wall_fixes }]. Null with fewer
// than two drawable rooms.
function floorPlanOf(rooms) {
  const FP = require('./floorPlanGeometry');
  const list = (Array.isArray(rooms) ? rooms : []).map((r) => ({ r, raw: withOpeningEdits(parseJson(r.capture, null), r.openings) })).filter((x) => x.raw && Array.isArray(x.raw.walls) && x.raw.walls.length);
  if (list.length < 2) return null;
  let longest = null;
  for (const x of list) for (const w of FP.segmentsOf(x.raw.walls)) if (!longest || w.width > longest.width) longest = w;
  if (!longest) return null;
  const shared = Math.atan2(longest.b.z - longest.a.z, longest.b.x - longest.a.x);
  const placed = [];
  for (const { r, raw } of list) {
    try {
      const prepared = prepareCapture(raw, r.wall_fixes);
      // Back from the room's own squaring-up to the phone's frame, then on to
      // the floor's: rotations about the same axis simply add.
      const capture = rotateCapture(prepared.capture, shared - prepared.angle);
      const plan = FP.planOf(capture, r.name || 'Room');
      if (!plan.walls.length) continue;
      const chain = chainWalls(plan.walls);
      placed.push({ r, plan, chain });
    } catch (e) { /* leave that room off the floor plan */ }
  }
  if (placed.length < 2) return null;
  let minX = Infinity; let minZ = Infinity; let maxX = -Infinity; let maxZ = -Infinity;
  for (const { plan } of placed) { minX = Math.min(minX, plan.bounds.minX); minZ = Math.min(minZ, plan.bounds.minZ); maxX = Math.max(maxX, plan.bounds.maxX); maxZ = Math.max(maxZ, plan.bounds.maxZ); }
  const P = (p) => ({ x: Math.round((p.x - minX) * 1000) / 1000, y: Math.round((p.z - minZ) * 1000) / 1000 });
  const shoelace = (pts) => { let s2 = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i]; const q = pts[(i + 1) % pts.length]; s2 += p.x * q.y - q.x * p.y; } return Math.abs(s2) / 2; };
  const outRooms = placed.map(({ r, plan, chain }) => {
    const outline = chain.points.map(P);
    const wallOut = (w) => ({ a: P(w.a), b: P(w.b), thickness_m: r2(w.thickness || 0.1), openings: (w.openings || []).map((o) => ({ kind: o.kind, from: Math.round(o.from * 1000) / 1000, to: Math.round(o.to * 1000) / 1000, width_m: r2(o.width), ...(o.leaves === 2 ? { leaves: 2 } : {}), ...(o.glazed ? { glazed: true } : {}) })) });
    return {
      id: r.id, name: r.name || 'Room', closed: chain.closed,
      outline, walls: chain.outline.map(wallOut), interior: chain.interior.map(wallOut),
      centroid: outline.length >= 3 ? polygonCentroid(outline) : P(plan.centroid),
      floor_m2: r2(chain.closed && outline.length >= 3 ? shoelace(outline) : plan.floorArea),
    };
  });
  return { rooms: outRooms, bounds: { w: r2(maxX - minX), h: r2(maxZ - minZ) }, floor_m2: r2(outRooms.reduce((s, x) => s + x.floor_m2, 0)) };
}
// The same, as captures in the floor's frame, for the PDF (floorPlanPdf draws
// from captures): one merged capture per floor.
function floorCaptureOf(rooms) {
  const FP = require('./floorPlanGeometry');
  const list = (Array.isArray(rooms) ? rooms : []).map((r) => ({ r, raw: withOpeningEdits(parseJson(r.capture, null), r.openings) })).filter((x) => x.raw && Array.isArray(x.raw.walls) && x.raw.walls.length);
  if (list.length < 2) return null;
  let longest = null;
  for (const x of list) for (const w of FP.segmentsOf(x.raw.walls)) if (!longest || w.width > longest.width) longest = w;
  const shared = Math.atan2(longest.b.z - longest.a.z, longest.b.x - longest.a.x);
  const merged = { walls: [], doors: [], windows: [], openings: [], objects: [] };
  const labels = [];
  for (const { r, raw } of list) {
    try {
      const prepared = prepareCapture(raw, r.wall_fixes);
      const c = rotateCapture(prepared.capture, shared - prepared.angle);
      for (const k of Object.keys(merged)) if (Array.isArray(c[k])) merged[k].push(...c[k]);
      const plan = FP.planOf(c, r.name || 'Room');
      labels.push({ name: r.name || 'Room', centroid: plan.centroid, floor_m2: plan.floorArea, outline: plan.outline });
    } catch (e) { /* skip */ }
  }
  return { capture: merged, labels };
}

// ── Rooms scanned on their own, joined into one floor ────────────────────────
// Each scan measures from wherever the phone was when it began, so rooms
// scanned one at a time share nothing. A room joined onto a floor carries
// where its own plan (squared up, its corner at 0,0, as on its own page) sits
// on that floor: plan_place { angle, x, y }: turned by angle (the same turn as
// rotateTransform: x' = cos·x + sin·y, y' = −sin·x + cos·y), then moved by x, y.
// Its own plan is canonical, so a rescan or a taped wall keeps it in place.
const WALL_GAP_M = 0.1;   // an internal wall: the two rooms' faces of it this far apart
function turnPt(p, angle) {
  const c = Math.cos(angle); const s = Math.sin(angle);
  return { x: c * p.x + s * p.y, y: -s * p.x + c * p.y };
}
function placePt(p, pl) {
  const q = turnPt(p, pl.angle || 0);
  return { x: q.x + (pl.x || 0), y: q.y + (pl.y || 0) };
}
function normAngle(a) {
  let t = a % (2 * Math.PI);
  if (t <= -Math.PI) t += 2 * Math.PI;
  if (t > Math.PI) t -= 2 * Math.PI;
  return Math.abs(t) < 1e-9 ? 0 : t;
}
function placementOf(v) {
  const o = parseJson(v, null);
  if (!o || typeof o !== 'object') return null;
  const angle = Number(o.angle); const x = Number(o.x); const y = Number(o.y);
  if (![angle, x, y].every(Number.isFinite) || Math.abs(x) > 500 || Math.abs(y) > 500) return null;
  return { angle: normAngle(angle), x, y };
}
function pointInPolygon(p, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i]; const b = pts[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
// The doors and open doorways of a room's plan (never windows), each with its
// middle, which way is into the room, and its width: where rooms meet.
function doorwaysOf(plan) {
  const out = [];
  if (!plan || !Array.isArray(plan.walls)) return out;
  const pts = Array.isArray(plan.outline) ? plan.outline : [];
  const centre = plan.centroid || polygonCentroid(pts);
  for (const w of plan.walls) {
    const dx = w.b.x - w.a.x; const dy = w.b.y - w.a.y; const len = Math.hypot(dx, dy);
    if (len < 0.05) continue;
    let n = { x: -dy / len, y: dx / len };
    const mid = { x: (w.a.x + w.b.x) / 2, y: (w.a.y + w.b.y) / 2 };
    const inward = pts.length >= 3 ? pointInPolygon({ x: mid.x + n.x * 0.2, y: mid.y + n.y * 0.2 }, pts) : (centre.x - mid.x) * n.x + (centre.y - mid.y) * n.y > 0;
    if (!inward) n = { x: -n.x, y: -n.y };
    for (const o of w.openings || []) {
      if (o.kind === 'window') continue;
      const f = (num(o.from) + num(o.to)) / 2;
      out.push({ wall: w.label || null, kind: o.kind, centre: { x: w.a.x + dx * f, y: w.a.y + dy * f }, normal: n, width: num(o.width_m) });
    }
  }
  return out;
}
// How much of one room's floor lies inside the others' (0–1), by sampling it.
function overlapOf(outline, others) {
  if (outline.length < 3 || !others.length) return 0;
  const xs = outline.map((p) => p.x); const ys = outline.map((p) => p.y);
  const step = Math.max(0.2, Math.min(0.4, (Math.max(...xs) - Math.min(...xs) + Math.max(...ys) - Math.min(...ys)) / 30));
  let mine = 0; let shared = 0;
  for (let x = Math.min(...xs) + step / 2; x < Math.max(...xs); x += step) {
    for (let y = Math.min(...ys) + step / 2; y < Math.max(...ys); y += step) {
      const p = { x, y };
      if (!pointInPolygon(p, outline)) continue;
      mine++;
      if (others.some((o) => o.length >= 3 && pointInPolygon(p, o))) shared++;
    }
  }
  return mine ? shared / mine : 0;
}
// How far a room's walls run along the others' (parallel, close): rooms that
// fit together share wall lines, front walls in line, a party wall.
function wallsAlong(walls, others) {
  let total = 0;
  for (const w of walls) {
    const dx = w.b.x - w.a.x; const dy = w.b.y - w.a.y; const len = Math.hypot(dx, dy);
    if (len < 0.3) continue;
    const ux = dx / len; const uy = dy / len;
    let best = 0;
    for (const o of others) {
      const ox = o.b.x - o.a.x; const oy = o.b.y - o.a.y; const ol = Math.hypot(ox, oy);
      if (ol < 0.3 || Math.abs(ux * oy - uy * ox) / ol > 0.09) continue;   // not parallel (about 5°)
      const off = Math.abs((o.a.x - w.a.x) * -uy + (o.a.y - w.a.y) * ux);
      if (off > 0.3) continue;
      const t1 = (o.a.x - w.a.x) * ux + (o.a.y - w.a.y) * uy; const t2 = (o.b.x - w.a.x) * ux + (o.b.y - w.a.y) * uy;
      const run = Math.min(len, Math.max(t1, t2)) - Math.max(0, Math.min(t1, t2));
      if (run > best) best = run;
    }
    total += Math.min(best, len);
  }
  return total;
}
// Where a room could go on a floor: for each of its doorways and each doorway
// of a room already placed (about the same width, facing the other way), the
// place that puts the two doorways together across an internal wall, scored by
// how little it overlaps the others and how much of its walls line up with
// theirs. Best first. placed: [{ id, name, plan, placement }]; room: { plan }.
function suggestPlacements(placed, room) {
  const plan = room && room.plan;
  if (!plan || !Array.isArray(plan.walls) || !plan.walls.length) return [];
  const list = (Array.isArray(placed) ? placed : []).filter((p) => p && p.plan && p.placement);
  if (!list.length) return [{ angle: 0, x: 0, y: 0, score: 0, via: null }];
  const mine = doorwaysOf(plan);
  const theirs = list.flatMap((p) => doorwaysOf(p.plan).map((d) => ({ ...d, room: p, centre: placePt(d.centre, p.placement), normal: turnPt(d.normal, p.placement.angle) })));
  const outlines = list.map((p) => (p.plan.outline || []).map((q) => placePt(q, p.placement)));
  const walls = list.flatMap((p) => p.plan.walls.map((w) => ({ a: placePt(w.a, p.placement), b: placePt(w.b, p.placement) })));
  const area = Math.max(1, num(plan.floor_m2));
  const out = [];
  for (const dB of mine) {
    for (const dA of theirs) {
      const diff = Math.abs(dA.width - dB.width);
      if (diff > 0.25) continue;
      let angle = Math.atan2(dB.normal.y, dB.normal.x) - Math.atan2(-dA.normal.y, -dA.normal.x);
      // Square with the rooms already down when it nearly is: each plan is
      // squared up by its own longest wall, so a house of square rooms comes
      // out square.
      const quarter = Math.round(angle / (Math.PI / 2)) * (Math.PI / 2);
      if (Math.abs(angle - quarter) < (4 * Math.PI) / 180) angle = quarter;
      angle = normAngle(angle);
      const c = turnPt(dB.centre, angle);
      const pl = { angle, x: dA.centre.x - dA.normal.x * WALL_GAP_M - c.x, y: dA.centre.y - dA.normal.y * WALL_GAP_M - c.y };
      const outline = (plan.outline || []).map((q) => placePt(q, pl));
      const overlap = overlapOf(outline, outlines);
      if (overlap > 0.35) continue;
      const along = wallsAlong(plan.walls.map((w) => ({ a: placePt(w.a, pl), b: placePt(w.b, pl) })), walls);
      const score = along - 6 * overlap * Math.sqrt(area) - 4 * diff;
      out.push({ angle: Math.round(angle * 1e6) / 1e6, x: Math.round(pl.x * 1000) / 1000, y: Math.round(pl.y * 1000) / 1000, score: Math.round(score * 100) / 100, overlap: Math.round(overlap * 100) / 100, via: { room_id: dA.room.id, room_name: dA.room.name || 'Room', wall: dA.wall, my_wall: dB.wall, kind: dA.kind } });
    }
  }
  out.sort((p, q) => q.score - p.score);
  // The same place reached through two doorways is one suggestion.
  const kept = [];
  for (const s of out) {
    if (kept.some((k) => Math.abs(normAngle(k.angle - s.angle)) < 0.035 && Math.hypot(k.x - s.x, k.y - s.y) < 0.2)) continue;
    kept.push(s);
    if (kept.length >= 8) break;
  }
  return kept;
}

// Rooms scanned in one go already share a frame: where each one's own plan
// sits on that floor, as floorPlanOf lays them out (so a floor scanned in one
// go can be added to by hand). { roomId: { angle, x, y } }.
function naturalPlacements(rooms) {
  const FP = require('./floorPlanGeometry');
  const list = (Array.isArray(rooms) ? rooms : []).map((r) => ({ r, raw: withOpeningEdits(parseJson(r.capture, null), r.openings) })).filter((x) => x.raw && Array.isArray(x.raw.walls) && x.raw.walls.length);
  if (!list.length) return {};
  let longest = null;
  for (const x of list) for (const w of FP.segmentsOf(x.raw.walls)) if (!longest || w.width > longest.width) longest = w;
  if (!longest) return {};
  const shared = Math.atan2(longest.b.z - longest.a.z, longest.b.x - longest.a.x);
  const each = [];
  for (const { r, raw } of list) {
    try {
      const prepared = prepareCapture(raw, r.wall_fixes);
      const d = shared - prepared.angle;
      const own = FP.planOf(prepared.capture, 'x');
      const turned = FP.planOf(rotateCapture(prepared.capture, d), 'x');
      if (!own.walls.length) continue;
      each.push({ id: r.id, d, o: { x: own.bounds.minX, y: own.bounds.minZ }, b: turned.bounds });
    } catch (e) { /* left off */ }
  }
  const minX = Math.min(...each.map((e) => e.b.minX)); const minY = Math.min(...each.map((e) => e.b.minZ));
  const out = {};
  for (const e of each) { const ro = turnPt(e.o, e.d); out[e.id] = { angle: normAngle(e.d), x: ro.x - minX, y: ro.y - minY }; }
  return out;
}

// A floor of rooms each placed by hand (or by a doorway): the same drawing as
// floorPlanOf. rooms: [{ id, name, plan, placement }], plan as planFromCapture.
function placedFloorPlan(rooms) {
  const list = (Array.isArray(rooms) ? rooms : []).filter((r) => r && r.plan && r.placement && Array.isArray(r.plan.walls) && r.plan.walls.length);
  if (list.length < 2) return null;
  const placed = list.map(({ id, name, plan, placement: pl }) => {
    const P = (p) => placePt(p, pl);
    const wallOut = (w) => ({ a: P(w.a), b: P(w.b), thickness_m: w.thickness_m, openings: (w.openings || []).map((o) => ({ kind: o.kind, from: o.from, to: o.to, width_m: o.width_m, ...(o.leaves === 2 ? { leaves: 2 } : {}), ...(o.glazed ? { glazed: true } : {}) })) });
    return { id, name: name || 'Room', closed: !!plan.closed, outline: (plan.outline || []).map(P), walls: plan.walls.map(wallOut), interior: (plan.interior || []).map(wallOut), centroid: P(plan.centroid || polygonCentroid(plan.outline || [])), floor_m2: plan.floor_m2 };
  });
  const pts = placed.flatMap((r) => [...r.outline, ...r.walls.flatMap((w) => [w.a, w.b])]);
  const minX = Math.min(...pts.map((p) => p.x)); const minY = Math.min(...pts.map((p) => p.y));
  const maxX = Math.max(...pts.map((p) => p.x)); const maxY = Math.max(...pts.map((p) => p.y));
  const S = (p) => ({ x: Math.round((p.x - minX) * 1000) / 1000, y: Math.round((p.y - minY) * 1000) / 1000 });
  const shift = (w) => ({ ...w, a: S(w.a), b: S(w.b) });
  const outRooms = placed.map((r) => ({ ...r, outline: r.outline.map(S), walls: r.walls.map(shift), interior: r.interior.map(shift), centroid: S(r.centroid) }));
  return { rooms: outRooms, bounds: { w: r2(maxX - minX), h: r2(maxY - minY) }, floor_m2: r2(outRooms.reduce((s, x) => s + num(x.floor_m2), 0)) };
}

// Move every surface of a capture across the floor by dx, dz.
function moveCapture(capture, dx, dz) {
  if (!capture || (!dx && !dz)) return capture;
  const mv = (list) => (Array.isArray(list) ? list.map((s) => {
    if (!s || !Array.isArray(s.transform) || s.transform.length < 16) return s;
    const m = s.transform.slice(); m[12] = num(m[12]) + dx; m[14] = num(m[14]) + dz;
    return { ...s, transform: m };
  }) : list);
  return { ...capture, walls: mv(capture.walls), doors: mv(capture.doors), windows: mv(capture.windows), openings: mv(capture.openings), objects: mv(capture.objects), floors: mv(capture.floors) };
}
// The same floor as one capture, for the plan PDF (floorPlanPdf draws from
// captures): each room as on its own page, then onto the floor. rooms: rows.
function placedFloorCapture(rooms) {
  const FP = require('./floorPlanGeometry');
  const merged = { walls: [], doors: [], windows: [], openings: [], objects: [] };
  const labels = [];
  for (const r of Array.isArray(rooms) ? rooms : []) {
    const pl = placementOf(r.plan_place);
    if (!pl) continue;
    try {
      const prepared = prepareCapture(withOpeningEdits(parseJson(r.capture, null), r.openings), r.wall_fixes);
      if (!prepared) continue;
      const own = FP.planOf(prepared.capture, 'x');
      if (!own.walls.length) continue;
      let c = moveCapture(prepared.capture, -own.bounds.minX, -own.bounds.minZ);
      c = moveCapture(rotateCapture(c, pl.angle), pl.x, pl.y);
      for (const k of Object.keys(merged)) if (Array.isArray(c[k])) merged[k].push(...c[k]);
      const plan = FP.planOf(c, r.name || 'Room');
      labels.push({ name: r.name || 'Room', centroid: plan.centroid, floor_m2: plan.floorArea, outline: plan.outline });
    } catch (e) { /* left off the sheet */ }
  }
  return labels.length >= 2 ? { capture: merged, labels } : null;
}

function polygonCentroid(pts) {
  if (!pts || pts.length < 3) return pts && pts.length ? { x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length } : { x: 0, y: 0 };
  let twice = 0; let cx = 0; let cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]; const q = pts[(i + 1) % pts.length];
    const cross = p.x * q.y - q.x * p.y;
    twice += cross; cx += (p.x + q.x) * cross; cy += (p.y + q.y) * cross;
  }
  if (Math.abs(twice) < 1e-9) return pts[0];
  return { x: cx / (3 * twice), y: cy / (3 * twice) };
}

// Everything a drawing of the room needs, whichever way it was measured:
//   segments  the walls as { label, a, b, height_m, openings: [{ kind, from, to, width_m, height_m }] }
//   floor     the outline polygon to tint
//   bounds    { w, h } in metres; centroid; objects (furniture the scanner saw)
// A typed rectangle or L-shape comes from outlineOf/layoutOpenings; a scanned
// room from its capture (the row's JSON string, or an already-parsed object).
// Null when there is nothing to draw yet.
function sceneOf(room) {
  const shape = room.shape || 'rectangular';
  if (shape === 'custom') {
    const plan = room.plan && typeof room.plan === 'object' ? room.plan : planFromCapture(parseJson(room.capture, null), room.name, { fixes: room.wall_fixes, openings: room.openings });
    if (!plan) return null;
    return {
      kind: 'plan',
      segments: plan.walls.map((w) => ({ label: w.label, a: w.a, b: w.b, height_m: w.height_m, thickness_m: w.thickness_m, openings: w.openings })),
      interior: (plan.interior || []).map((w) => ({ a: w.a, b: w.b, height_m: w.height_m, thickness_m: w.thickness_m, openings: w.openings || [] })),
      floor: plan.outline, bounds: plan.bounds, centroid: plan.centroid, objects: plan.objects || [],
      floor_m2: plan.floor_m2, length_m: plan.bounds.w, width_m: plan.bounds.h, height_m: num(room.height_m) || plan.height_m,
    };
  }
  const outline = outlineOf(room);
  if (!outline) return null;
  const walls = wallsOf(room);
  const layout = layoutOpenings(room);
  const n = outline.points.length;
  const segments = outline.points.map((p, i) => {
    const label = walls[i] ? walls[i].label : null;
    return {
      label, a: p, b: outline.points[(i + 1) % n], height_m: walls[i] ? walls[i].height_m : (num(room.height_m) || DEFAULT_HEIGHT),
      openings: layout.filter((l) => l.wall === label).map((l) => ({ kind: l.opening.kind, from: l.from, to: l.to, width_m: l.opening.width_m, height_m: l.opening.height_m, ...(l.opening.leaves === 2 ? { leaves: 2 } : {}), ...(l.opening.glazed ? { glazed: true } : {}) })),
    };
  });
  return {
    kind: 'outline', segments, interior: [], floor: outline.points, bounds: outline.bounds, centroid: polygonCentroid(outline.points), objects: [],
    floor_m2: r2(floorAreaOf(room)), length_m: num(room.length_m), width_m: num(room.width_m), height_m: num(room.height_m) || DEFAULT_HEIGHT,
  };
}

// ── The scan check ───────────────────────────────────────────────────────────
// After a scan, the things worth a second look before the room is priced:
// walls that didn't join, a wall the scanner wasn't sure of, an odd height, a
// door it missed, a floor reading that disagrees with the walls. Each warning
// that is about one wall names it, so the page can offer the tape for it.
// Returns { ok, items: [{ level: 'ok'|'info'|'warn', code, text, wall? }] },
// or null for a room with no scan.
const listOf = (xs) => (xs.length <= 1 ? xs.join('') : xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1]);
function scanCheck(room, plan) {
  if (!plan || !Array.isArray(plan.walls)) return null;
  const items = [];
  const say = (level, code, text, wall) => items.push({ level, code, text, ...(wall ? { wall } : {}) });
  const walls = plan.walls;
  const labels = (ws) => listOf(ws.map((w) => w.label));
  const q = quantities(room);
  if (walls.length < 3) say('warn', 'few_walls', 'Only ' + walls.length + (walls.length === 1 ? ' wall was' : ' walls were') + ' picked up. Scan the room again and walk right round it.');
  else if (!plan.closed) {
    say('warn', 'gap', (plan.gap && plan.gap.after && plan.gap.before ? 'The walls didn\'t meet between wall ' + plan.gap.after + ' and wall ' + plan.gap.before + ' (a ' + num(plan.gap.m).toFixed(1) + ' m gap)' : 'The walls didn\'t join up all the way round')
      + '. The floor area is ' + (plan.floor_source === 'scanner' ? 'the scanner\'s own floor reading' : 'a best guess') + ': scan that corner again, or tape a wall.', plan.gap ? plan.gap.after : null);
  } else say('ok', 'closed', 'The walls joined all the way round.');
  const tallest = walls.reduce((h, w) => Math.max(h, num(w.height_m)), 0);
  const short = walls.filter((w) => !w.sloped && tallest - num(w.height_m) > 0.3 && num(w.length_m) >= 0.4);
  if (short.length) say('warn', 'height', 'Wall' + (short.length > 1 ? 's ' : ' ') + labels(short) + (short.length > 1 ? ' read' : ' reads') + ' lower than the rest (' + num(short[0].height_m).toFixed(2) + ' m against ' + tallest.toFixed(2) + ' m). A half-height wall, or the scanner missed the top: check ' + (short.length > 1 ? 'them' : 'it') + '.', short[0].label);
  const sloped = walls.filter((w) => w.sloped);
  if (sloped.length) say('info', 'sloped', 'Wall' + (sloped.length > 1 ? 's ' : ' ') + labels(sloped) + (sloped.length > 1 ? ' sit' : ' sits') + ' under a sloped ceiling, so ' + (sloped.length > 1 ? 'their' : 'its') + ' area is measured (' + sloped.map((w) => w.label + ' ' + num(w.area_m2).toFixed(1) + ' m²').join(', ') + '), not length × height.');
  // A wall checked with a tape is settled, however unsure the scanner was.
  const unsure = walls.filter((w) => w.confidence === 'low' && !w.taped);
  if (unsure.length) say('warn', 'confidence', 'The scanner wasn\'t sure of wall' + (unsure.length > 1 ? 's ' : ' ') + labels(unsure) + '. Tape ' + (unsure.length > 1 ? 'them' : 'it') + ' to be sure.', unsure[0].label);
  const unsureOps = walls.flatMap((w) => (w.openings || []).filter((o) => o.confidence === 'low').map((o) => 'the ' + o.kind + ' on wall ' + w.label));
  if (unsureOps.length) say('warn', 'opening_confidence', 'The scanner wasn\'t sure of ' + listOf(unsureOps) + '. Check ' + (unsureOps.length > 1 ? 'their sizes' : 'its size') + ' below.');
  // Doors the scanner can't name on its own, read from their size and where
  // they sit — said, so the builder can put it right if the reading is wrong.
  const readAs = walls.flatMap((w) => (w.openings || []).filter((o) => o.kind === 'door' && !o.edited && (o.scanned === 'window' || o.leaves === 2)).map((o) => ({ o, wall: w.label })));
  if (readAs.length) {
    say('info', 'doors_read', readAs.map(({ o, wall }) => (o.scanned === 'window'
      ? 'The glass on wall ' + wall + ' comes down to the floor, so it\'s down as ' + lowerFirst(openingName(o))
      : 'The door on wall ' + wall + ' is ' + num(o.width_m).toFixed(2) + ' m wide, so it\'s down as double doors')).join('. ') + '. If that\'s wrong, change it under Doors, windows & openings.', readAs[0].wall);
  }
  const loose = openingsOf(room).filter((o) => o.source === 'measured' && !o.wall);
  if (loose.length) say('warn', 'unplaced', loose.length + ' ' + (loose.length > 1 ? 'doors or windows weren\'t' : (loose[0].kind === 'window' ? 'window wasn\'t' : 'door or opening wasn\'t')) + ' on any wall the scanner saw. Check ' + (loose.length > 1 ? 'them' : 'it') + ' below, or delete ' + (loose.length > 1 ? 'them' : 'it') + '.');
  if (q.doors + q.openings === 0) say('warn', 'no_door', 'No door was picked up. If the room has one, add it below, or scan again starting in the doorway.');
  if (plan.closed && num(plan.scanner_floor_m2) > 0 && num(plan.floor_m2) > 0 && Math.abs(plan.scanner_floor_m2 - plan.floor_m2) / plan.floor_m2 > 0.1) say('warn', 'floor', 'The scanner\'s floor reading (' + num(plan.scanner_floor_m2).toFixed(1) + ' m²) and the walls (' + num(plan.floor_m2).toFixed(1) + ' m²) are more than 10% apart. Tape the longest wall to settle it.', (walls.reduce((b, w) => (num(w.length_m) > num(b.length_m) ? w : b), walls[0]) || {}).label);
  const fixes = Array.isArray(plan.fixes) ? plan.fixes : [];
  const stale = fixes.filter((f) => !f.applied);
  if (stale.length) say('warn', 'stale_fix', 'The tape measurement for wall' + (stale.length > 1 ? 's ' : ' ') + listOf(stale.map((f) => f.label)) + ' no longer matches the scan, so it isn\'t used. Tape ' + (stale.length > 1 ? 'them' : 'it') + ' again.', stale[0].label);
  const taped = fixes.filter((f) => f.applied);
  if (taped.length) say('info', 'taped', taped.map((f) => 'Wall ' + f.label + ' taped at ' + num(f.length_m).toFixed(2) + ' m (the scan read ' + num(f.scanned_m || f.read_m).toFixed(2) + ' m)').join('. ') + '.');
  if (plan.interior && plan.interior.length) say('info', 'interior', plan.interior.length + (plan.interior.length > 1 ? ' walls' : ' wall') + ' inside the room (a wardrobe front, a partition) ' + (plan.interior.length > 1 ? 'are' : 'is') + ' drawn dashed and not counted in the wall area.');
  return { ok: !items.some((i) => i.level === 'warn'), items };
}

// ── What the scanner saw, for pricing ───────────────────────────────────────
// RoomPlan names what it sees in a room (storage, sink, bathtub, fireplace,
// stairs…) and measures each as a box. For pricing, that becomes the things a
// builder prices from: the run of kitchen base and wall units and the worktop
// over them, the bath and its size, the fireplace's width, the stairs. Base
// and wall units are told apart by how far off the floor they sit.
const FITTING_NAMES = { bathtub: 'Bath', toilet: 'Toilet', sink: 'Sink', fireplace: 'Fireplace', stairs: 'Stairs', refrigerator: 'Fridge', oven: 'Oven', dishwasher: 'Dishwasher', 'washer dryer': 'Washing machine / dryer', stove: 'Cooker / hob', storage: 'Cupboard / wardrobe', bed: 'Bed', sofa: 'Sofa', chair: 'Chair', table: 'Table', television: 'TV' };
const APPLIANCES = ['refrigerator', 'oven', 'dishwasher', 'washer dryer', 'stove'];
const FURNITURE = ['bed', 'sofa', 'chair', 'table', 'television'];
const sizeOf = (o) => num(o.width_m).toFixed(2) + ' × ' + num(o.depth_m).toFixed(2) + ' m';
function fittingsOf(plan, room) {
  const objs = plan && Array.isArray(plan.objects) ? plan.objects : [];
  if (!objs.length) return null;
  const is = (o, ...cats) => cats.includes(o.category);
  const bathroomish = objs.some((o) => is(o, 'toilet', 'bathtub'));
  const kitchenish = /kitchen|utility/i.test(String((room && (room.room_type || room.name)) || '')) || objs.some((o) => is(o, 'stove', 'oven', 'dishwasher', 'refrigerator')) || (objs.some((o) => is(o, 'sink')) && !bathroomish && objs.some((o) => is(o, 'storage')));
  const tall = (o) => num(o.height_m) >= 1.6 && (o.bottom_m == null || num(o.bottom_m) < 0.3);
  const high = (o) => o.bottom_m != null && num(o.bottom_m) >= 1.0;
  const low = (o) => !tall(o) && !high(o) && num(o.height_m) <= 1.15;
  const run = (list) => list.reduce((s, o) => s + num(o.width_m), 0);
  let kitchen = null;
  const used = new Set();
  if (kitchenish) {
    const storage = objs.filter((o) => is(o, 'storage'));
    const base = storage.filter(low); const wall = storage.filter(high); const tallUnits = storage.filter(tall);
    const inRun = objs.filter((o) => is(o, 'dishwasher', 'washer dryer', 'sink', 'stove') || (is(o, 'oven') && num(o.height_m) <= 1.0));
    const baseRun = run(base) + run(inRun);
    if (base.length || wall.length || tallUnits.length) {
      kitchen = {
        base_units: base.length, base_run_m: r1(baseRun), wall_units: wall.length, wall_run_m: r1(run(wall)),
        tall_units: tallUnits.length, tall_run_m: r1(run(tallUnits)), worktop_m: r1(baseRun), in_run: inRun.map((o) => FITTING_NAMES[o.category] || o.category),
      };
      for (const o of [...base, ...wall, ...tallUnits]) used.add(o);
    }
  }
  const groups = new Map();
  for (const o of objs) {
    if (used.has(o) || FURNITURE.includes(o.category)) continue;
    const key = o.category;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(o);
  }
  const items = [...groups.entries()].map(([cat, list]) => {
    const name = FITTING_NAMES[cat] || (cat.charAt(0).toUpperCase() + cat.slice(1));
    const sizes = list.map((o) => (cat === 'stairs' ? num(o.width_m).toFixed(2) + ' m wide, ' + num(o.depth_m).toFixed(2) + ' m long, rising ' + num(o.height_m).toFixed(2) + ' m' : cat === 'fireplace' ? num(o.width_m).toFixed(2) + ' m wide' : sizeOf(o) + (cat === 'storage' && tall(o) ? ', ' + num(o.height_m).toFixed(1) + ' m tall' : '')));
    return { category: cat, item: name, count: list.length, sizes, appliance: APPLIANCES.includes(cat) };
  });
  const furnitureCounts = {};
  for (const o of objs) if (FURNITURE.includes(o.category)) furnitureCounts[o.category] = (furnitureCounts[o.category] || 0) + 1;
  const furniture = Object.entries(furnitureCounts).map(([cat, count]) => ({ category: cat, item: FITTING_NAMES[cat] || cat, count }));
  const lines = [];
  if (kitchen) {
    const bits = [];
    if (kitchen.base_units || kitchen.in_run.length) bits.push('about ' + kitchen.base_run_m.toFixed(1) + ' m of base units (' + kitchen.base_units + ' unit' + (kitchen.base_units === 1 ? '' : 's') + (kitchen.in_run.length ? ' plus the ' + listOf(kitchen.in_run.map((x) => x.toLowerCase())) + ' in the run' : '') + ')');
    if (kitchen.wall_units) bits.push(kitchen.wall_run_m.toFixed(1) + ' m of wall units (' + kitchen.wall_units + ')');
    if (kitchen.tall_units) bits.push(kitchen.tall_units + ' tall unit' + (kitchen.tall_units === 1 ? '' : 's'));
    lines.push('Kitchen: ' + bits.join(', ') + (kitchen.worktop_m > 0 ? '; worktop about ' + kitchen.worktop_m.toFixed(1) + ' m long' : '') + '.');
  }
  for (const it of items.filter((x) => !x.appliance)) lines.push((it.count > 1 ? it.count + ' × ' : '') + it.item + ': ' + it.sizes.join('; ') + '.');
  const appl = items.filter((x) => x.appliance);
  if (appl.length) lines.push('Appliances: ' + appl.map((x) => (x.count > 1 ? x.count + ' × ' : '') + x.item.toLowerCase()).join(', ') + '.');
  const word = (f) => (f.item === 'TV' ? 'TV' : f.item.toLowerCase()) + (f.count > 1 ? 's' : '');
  if (furniture.length) lines.push('Furniture to move or protect: ' + furniture.map((f) => f.count + ' ' + word(f)).join(', ') + '.');
  return { kitchen, items, furniture, lines };
}
// The plan of a scanned room from a row as stored (or as sent to the page).
function planOfRoom(room) {
  if (!room) return null;
  if (room.plan && typeof room.plan === 'object') return room.plan;
  const capture = parseJson(room.capture, null);
  return capture ? planFromCapture(capture, room.name, { fixes: room.wall_fixes, openings: room.openings }) : null;
}

// A short, factual description of a room for the pricing take-off: the
// quantities are stated as ground truth so the model measures nothing twice.
// ── Which rooms a job's description is about ─────────────────────────────────
// A job starts with one description ("Alterations to a living room. Green
// wallpaper and new flooring"). When a room is added that the description
// never mentions (a kitchen), that work is not the kitchen's: the room needs
// its own, and nothing is priced or painted there until it has some.
const ROOM_KINDS = [
  ['living', 'the living room', /\b(living|sitting|family|reception|front|drawing)[\s-]?rooms?\b|\blounges?\b/],
  ['kitchen', 'the kitchen', /\bkitchens?\b/],
  ['dining', 'the dining room', /\bdining\b|\bdiners?\b/],
  ['bedroom', 'the bedroom', /\bbed[\s-]?rooms?\b|\bbox[\s-]?rooms?\b|\bnurser(y|ies)\b|\bguest[\s-]?rooms?\b/],
  ['bathroom', 'the bathroom', /\bbath[\s-]?rooms?\b|\bshower[\s-]?rooms?\b|\bwet[\s-]?rooms?\b|\ben[\s-]?suites?\b/],
  ['wc', 'the WC', /\bw\.?c\.?s?\b|\btoilets?\b|\bcloak[\s-]?rooms?\b|\bloo\b/],
  ['hall', 'the hall', /\bhall(way)?s?\b|\bentrance\b|\bporch(es)?\b|\bvestibule\b/],
  ['landing', 'the landing', /\blandings?\b|\bstair(s|case|way)?\b/],
  ['utility', 'the utility room', /\butility\b/],
  ['office', 'the office', /\boffices?\b|\bstudy\b/],
  ['conservatory', 'the conservatory', /\bconservator(y|ies)\b|\borangery\b/],
  ['garage', 'the garage', /\bgarages?\b/],
  ['loft', 'the loft', /\blofts?\b|\battics?\b/],
];
const WHOLE_HOUSE = /\b(whole|entire|full)[\s-]+(house|property|flat|home|bungalow|ground floor|first floor|downstairs|upstairs)\b|\bthroughout the (house|property|flat|home)\b|\b(all|every)\s+(the\s+)?rooms?\b|\b(house|property)[\s-]?wide\b|\brewire\b|\b(full|complete)\s+(refurb|refurbishment|renovation)\b/;
function roomKinds(text) {
  const t = String(text || '').toLowerCase();
  return ROOM_KINDS.filter(([, , re]) => re.test(t)).map(([k]) => k);
}
// { covers: 'none' (no description) | 'all' (the whole place, or no room
// named) | 'this' (names this room) | 'other' (names other rooms only) |
// 'unknown' (can't tell what this room is), named: 'the living room' }
function briefCoverage(brief, room) {
  const b = String(brief || '').trim();
  if (!b) return { covers: 'none', named: '' };
  if (WHOLE_HOUSE.test(b.toLowerCase())) return { covers: 'all', named: '' };
  const named = roomKinds(b);
  if (!named.length) return { covers: 'all', named: '' };
  const label = listOf(named.map((k) => ROOM_KINDS.find((x) => x[0] === k)[1]));
  const mine = roomKinds(((room && room.name) || '') + ' ' + ((room && room.room_type) || ''));
  if (!mine.length) return { covers: 'unknown', named: label };
  return { covers: mine.some((k) => named.includes(k)) ? 'this' : 'other', named: label };
}

// inJob: the room is one of several in a job whose own description is
// priced too, so the room's work is labelled as the part of that job done in
// this room (priced once), and a room note that only repeats the job's
// description is left out.
function describeForPricing(room, q, survey, opts) {
  const inJob = !!(opts && opts.inJob);
  const plan = room.dims_source === 'measured' || room.shape === 'custom' ? planOfRoom(room) : null;
  const taped = plan && Array.isArray(plan.fixes) ? plan.fixes.filter((f) => f.applied).map((f) => f.label) : [];
  const src = ({ measured: 'measured by LiDAR scan' + (taped.length ? ', wall' + (taped.length > 1 ? 's ' : ' ') + listOf(taped) + ' checked with a tape' : ''), stated: 'dimensions given by the builder', estimated: 'estimated by AI from photos' })[room.dims_source] || 'dimensions not yet confirmed';
  const lines = [];
  lines.push('ROOM SURVEY: ' + (room.name || 'Room') + (room.room_type && room.room_type !== room.name ? ' (' + room.room_type + ')' : '') + (room.floor_level ? ', ' + room.floor_level + ' floor' : '') + (survey && survey.address ? ', at ' + survey.address : '') + '.');
  if (q && q.complete) {
    lines.push('Dimensions (' + src + '): ' + num(room.length_m) + 'm × ' + num(room.width_m) + 'm, ceiling ' + q.height_m + 'm' + (room.shape === 'l_shape' ? ', L-shaped' : room.shape === 'custom' ? ', ' + q.wall_count + ' walls' : '') + '.');
    lines.push('QUANTITIES — use these exactly for any area or length based item; do not re-measure:');
    lines.push('- Floor area ' + q.floor_m2 + ' m². Ceiling area ' + q.ceiling_m2 + ' m².');
    lines.push('- Wall area ' + q.wall_gross_m2 + ' m² gross, ' + q.wall_net_m2 + ' m² net of openings (' + q.openings_m2 + ' m² of doors/windows).');
    lines.push('- Perimeter ' + q.perimeter_m + ' m. Skirting ' + q.skirting_m + ' m. Coving/cornice ' + q.coving_m + ' m.');
    lines.push('- Doors ' + q.doors + ', windows ' + q.windows + (q.window_m2 ? ' (' + q.window_m2 + ' m² glazed)' : '') + (q.openings ? ', open doorways ' + q.openings : '') + '.');
    // A pair of doors or a glazed door is its own door set, priced as one.
    const sets = openingsOf(room).filter((o) => o.kind === 'door' && (o.leaves === 2 || o.glazed));
    if (sets.length) lines.push('- Door sets: ' + sets.map((o) => (o.count > 1 ? o.count + ' × ' : '') + openingName(o) + ' ' + o.width_m + ' × ' + o.height_m + ' m' + (o.wall ? ' on wall ' + o.wall : '')).join('; ') + '. Each is one door set (a pair of leaves and/or glazing), not two single doors or a window.');
    const sloped = (q.walls || []).filter((w) => w.sloped);
    if (sloped.length) lines.push('- Sloped ceiling: wall' + (sloped.length > 1 ? 's ' : ' ') + listOf(sloped.map((w) => w.label)) + ' sit under it, and the wall area above allows for the slope.');
  } else {
    lines.push('Dimensions not recorded yet — ask the builder for the room size before pricing area-based work.');
  }
  // What the scanner saw, measured: the kitchen run, the bath, the stairs…
  // It replaces the scanner's own entries in the features list, which only
  // count the same things.
  const fittings = plan ? fittingsOf(plan, room) : null;
  if (fittings && fittings.lines.length) {
    lines.push('SEEN BY THE LIDAR SCANNER (sizes measured; use them for any kitchen, bathroom, fireplace, stair or clearance work):');
    for (const l of fittings.lines) lines.push('- ' + l);
  }
  const features = (parseJson(room.features, []) || []).filter((f) => !(fittings && fittings.lines.length && f.source === 'measured'));
  if (Array.isArray(features) && features.filter((f) => num(f.count) > 0).length) lines.push('Counted in the room: ' + features.filter((f) => num(f.count) > 0).map((f) => Math.round(num(f.count)) + ' × ' + f.item + (f.notes ? ' (' + f.notes + ')' : '')).join('; ') + '.');
  const fin = parseJson(room.finishes, null);
  if (fin && typeof fin === 'object') {
    const bits = ['floor', 'walls', 'ceiling', 'woodwork'].map((k) => fin[k] && (fin[k].type || fin[k].condition) ? k + ': ' + [fin[k].type, fin[k].condition ? fin[k].condition + ' condition' : null].filter(Boolean).join(', ') : null).filter(Boolean);
    if (bits.length) lines.push('Existing finishes — ' + bits.join('; ') + '.');
  }
  const hazards = parseJson(room.hazards, []);
  if (Array.isArray(hazards) && hazards.length) lines.push('Hazards / watch-outs: ' + hazards.join('; ') + '.');
  if (room.condition_notes) lines.push('Condition: ' + String(room.condition_notes).slice(0, 600));
  const notes = parseJson(room.notes, []);
  if (Array.isArray(notes) && notes.length) lines.push('Builder\'s notes: ' + notes.slice(-6).map((n) => n.text).join(' | ').slice(0, 800));
  const work = String(room.work_wanted || '').trim();
  const brief = String((opts && opts.brief) || '').trim();
  const repeatsBrief = inJob && brief && (work === brief || brief.includes(work));
  if (work && !repeatsBrief) lines.push((inJob ? 'Work in this room (part of the job above — price each item once, not again from the job description): ' : 'WORK TO PRICE (price only this): ') + work.slice(0, 800));
  else if (!work && inJob && briefCoverage(brief, room).covers === 'other') lines.push('Work in this room: none given yet. The job description is about ' + briefCoverage(brief, room).named + ', not this room — do not price that work here; list this room under missing information.');
  return lines.join('\n');
}

// The whole job for MAX: what needs done, then every measured room with its
// quantities (describeForPricing) so area-based work is priced from the
// survey rather than re-estimated. Rooms with no size yet are named, so MAX
// prices their work from the description and says what it assumed.
function describeJobForPricing(survey, rooms) {
  const lines = [];
  lines.push('JOB: ' + (survey.title || 'Job') + (survey.address && survey.address !== survey.title ? ', at ' + survey.address : '') + (survey.customer_name ? ', for ' + survey.customer_name : '') + '.');
  if (survey.brief) lines.push('WHAT NEEDS DONE (price this): ' + String(survey.brief).slice(0, 2000));
  if (survey.notes) lines.push('Site notes: ' + String(survey.notes).slice(0, 600));
  const list = Array.isArray(rooms) ? rooms : [];
  const measured = list.filter((r) => quantities(r).complete);
  const unmeasured = list.filter((r) => !quantities(r).complete);
  if (measured.length) {
    lines.push('');
    lines.push('ROOMS SURVEYED (' + measured.length + ') — use these quantities exactly for any area or length based item; do not re-measure:');
    for (const r of measured) { lines.push(''); lines.push(describeForPricing(r, quantities(r), null, { inJob: true, brief: survey.brief })); }
  }
  const brief = String(survey.brief || '').trim();
  const ownWork = (r) => { const w = String(r.work_wanted || '').trim(); return w && !(brief && (w === brief || brief.includes(w))) ? w : ''; };
  if (unmeasured.length) lines.push('Rooms not measured yet: ' + unmeasured.map((r) => (r.name || 'Room') + (ownWork(r) ? ' (' + ownWork(r).slice(0, 200) + ')' : '')).join('; ') + '. Price their work from the description and state the sizes assumed.');
  const idle = list.filter((r) => !String(r.work_wanted || '').trim() && briefCoverage(brief, r).covers === 'other');
  if (idle.length) lines.push('No work given yet for ' + listOf(idle.map((r) => r.name || 'Room')) + ': the description above is about ' + briefCoverage(brief, idle[0]).named + ', so do not price its work in ' + (idle.length > 1 ? 'those rooms' : 'that room') + '. Name ' + (idle.length > 1 ? 'them' : 'it') + ' under missing information.');
  return lines.join('\n');
}

module.exports = {
  quantities, wallsOf, openingsOf, openingExtras, openingName, lowerFirst, withOpeningEdits, layoutOpenings, outlineOf, floorAreaOf, planFromCapture, alignCapture, alignAngle, rotateTransform, rotateCapture, sceneOf, polygonCentroid,
  polygonArea3D, stretchCapture, prepareCapture, wallFixList, settleWallFixes, scanCheck, fittingsOf, planOfRoom, floorPlanOf, floorCaptureOf, SECTION_TYPES,
  turnPt, placePt, placementOf, doorwaysOf, suggestPlacements, naturalPlacements, placedFloorPlan, placedFloorCapture, moveCapture, WALL_GAP_M,
  describeForPricing, describeJobForPricing, briefCoverage, roomKinds, parseJson, DEFAULT_HEIGHT, WALL_LABELS, num, r2, r1,
};
