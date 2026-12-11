// Client-side mirror of server/surveyGeometry.js, so the room page can show
// quantities and the plan sketch the instant a number changes. The server
// recomputes and stores the authoritative figures on every save; keep the two
// in step.

export const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
export const r2 = (n) => Math.round(num(n) * 100) / 100;
export const DEFAULT_HEIGHT = 2.4;
export const WALL_LABELS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

export function wallsOf(room) {
  const H = num(room.height_m) || DEFAULT_HEIGHT;
  const L = num(room.length_m); const W = num(room.width_m);
  const shape = room.shape || 'rectangular';
  if (shape === 'custom') {
    // A wall under a sloped ceiling carries its measured area (iOS 17 scans).
    return (Array.isArray(room.walls) ? room.walls : []).filter((w) => num(w.length_m) > 0).map((w, i) => ({ label: w.label || WALL_LABELS[i] || String(i + 1), length_m: r2(w.length_m), height_m: r2(num(w.height_m) || H), ...(num(w.area_m2) > 0 ? { area_m2: r2(w.area_m2) } : {}), ...(w.sloped ? { sloped: true } : {}), ...(w.taped ? { taped: true } : {}) }));
  }
  if (L <= 0 || W <= 0) return [];
  if (shape === 'l_shape') {
    const a = Math.min(num(room.notch_length_m), L * 0.95);
    const b = Math.min(num(room.notch_width_m), W * 0.95);
    if (a > 0 && b > 0) {
      return [
        { label: 'A', length_m: r2(L), height_m: H }, { label: 'B', length_m: r2(W - b), height_m: H }, { label: 'C', length_m: r2(a), height_m: H },
        { label: 'D', length_m: r2(b), height_m: H }, { label: 'E', length_m: r2(L - a), height_m: H }, { label: 'F', length_m: r2(W), height_m: H },
      ];
    }
  }
  return [{ label: 'A', length_m: r2(L), height_m: H }, { label: 'B', length_m: r2(W), height_m: H }, { label: 'C', length_m: r2(L), height_m: H }, { label: 'D', length_m: r2(W), height_m: H }];
}

export function floorAreaOf(room) {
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

export function openingsOf(room) {
  return (Array.isArray(room.openings) ? room.openings : []).map((o, i) => {
    const out = {
      id: o.id || 'op' + (i + 1), kind: ['door', 'window', 'opening'].includes(o.kind) ? o.kind : 'opening',
      width_m: r2(num(o.width_m)), height_m: r2(num(o.height_m)), count: Math.max(1, Math.round(num(o.count) || 1)), wall: o.wall || null, notes: o.notes || '', source: o.source || 'user',
    };
    if (out.kind === 'door' && num(o.leaves) === 2) out.leaves = 2;
    if (out.kind === 'door' && o.glazed === true) out.glazed = true;
    return out;
  }).filter((o) => o.width_m > 0 && o.height_m > 0);
}

// What an opening is, in words, and the types a builder can pick: a door can
// be a pair and glazed (the scanner has no name for either, and often reads
// a glazed door as a window).
export function openingName(o) {
  if (!o || o.kind === 'window') return 'Window';
  if (o.kind !== 'door') return 'Opening';
  if (num(o.leaves) === 2 && o.glazed) return num(o.width_m) >= 2.2 ? 'Glazed doors (bifold or patio)' : 'Glazed double doors';
  if (num(o.leaves) === 2) return 'Double doors';
  return o.glazed ? 'Glazed door' : 'Door';
}
export const OPENING_TYPES = [
  ['door', 'Door', { kind: 'door', leaves: 1, glazed: false }],
  ['double', 'Double doors', { kind: 'door', leaves: 2, glazed: false }],
  ['glazed', 'Glazed door', { kind: 'door', leaves: 1, glazed: true }],
  ['glazed-double', 'Glazed double doors (French or patio)', { kind: 'door', leaves: 2, glazed: true }],
  ['window', 'Window', { kind: 'window', leaves: 1, glazed: false }],
  ['opening', 'Opening (no door)', { kind: 'opening', leaves: 1, glazed: false }],
];
export function openingType(o) {
  if (!o || o.kind !== 'door') return o && o.kind === 'window' ? 'window' : 'opening';
  return (o.glazed ? 'glazed' : '') + (o.glazed && num(o.leaves) === 2 ? '-' : '') + (num(o.leaves) === 2 ? 'double' : '') || 'door';
}

export function quantities(room) {
  const H = num(room.height_m) || DEFAULT_HEIGHT;
  const walls = wallsOf(room);
  const openings = openingsOf(room);
  const perimeter = walls.reduce((s, w) => s + w.length_m, 0);
  const floor = floorAreaOf(room);
  const wallGross = walls.reduce((s, w) => s + (num(w.area_m2) > 0 ? num(w.area_m2) : w.length_m * (num(w.height_m) || H)), 0);
  const openingsArea = openings.reduce((s, o) => s + o.width_m * o.height_m * o.count, 0);
  const doorWidths = openings.filter((o) => o.kind !== 'window').reduce((s, o) => s + o.width_m * o.count, 0);
  return {
    complete: floor > 0 && perimeter > 0,
    height_m: r2(H), floor_m2: r2(floor), ceiling_m2: r2(floor), perimeter_m: r2(perimeter),
    wall_gross_m2: r2(wallGross), openings_m2: r2(openingsArea), wall_net_m2: r2(Math.max(0, wallGross - openingsArea)),
    skirting_m: r2(Math.max(0, perimeter - doorWidths)), coving_m: r2(perimeter), volume_m3: r2(floor * H),
    window_m2: r2(openings.filter((o) => o.kind === 'window').reduce((s, o) => s + o.width_m * o.height_m * o.count, 0)),
    doors: openings.filter((o) => o.kind === 'door').reduce((s, o) => s + o.count, 0),
    windows: openings.filter((o) => o.kind === 'window').reduce((s, o) => s + o.count, 0),
    openings: openings.filter((o) => o.kind === 'opening').reduce((s, o) => s + o.count, 0),
    walls, wall_count: walls.length,
  };
}

export function layoutOpenings(room) {
  const walls = wallsOf(room);
  const openings = openingsOf(room);
  if (!walls.length) return [];
  const byWall = new Map(walls.map((w) => [w.label, []]));
  const used = (label) => byWall.get(label).reduce((s, o) => s + o.width_m, 0);
  const assigned = openings.filter((o) => o.wall && byWall.has(o.wall));
  const loose = openings.filter((o) => !(o.wall && byWall.has(o.wall)));
  for (const o of assigned) for (let c = 0; c < o.count; c++) byWall.get(o.wall).push(o);
  for (const o of loose) {
    for (let c = 0; c < o.count; c++) {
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

export function outlineOf(room) {
  const L = num(room.length_m); const W = num(room.width_m);
  const shape = room.shape || 'rectangular';
  if (shape === 'custom' || L <= 0 || W <= 0) return null;
  if (shape === 'l_shape') {
    const a = Math.min(num(room.notch_length_m), L * 0.95);
    const b = Math.min(num(room.notch_width_m), W * 0.95);
    if (a > 0 && b > 0) return { points: [{ x: 0, y: 0 }, { x: L, y: 0 }, { x: L, y: W - b }, { x: L - a, y: W - b }, { x: L - a, y: W }, { x: 0, y: W }], bounds: { w: L, h: W } };
  }
  return { points: [{ x: 0, y: 0 }, { x: L, y: 0 }, { x: L, y: W }, { x: 0, y: W }], bounds: { w: L, h: W } };
}

export function polygonCentroid(pts) {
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

// Everything a drawing of the room needs, whichever way it was measured —
// the mirror of sceneOf on the server. A scanned room arrives with its `plan`
// from the server (walls in place, openings on them, furniture); a typed
// rectangle or L-shape is built here from its sizes. Null when there is
// nothing to draw yet.
//   segments  [{ label, a, b, height_m, openings: [{ kind, from, to, width_m, height_m }] }]
//   floor     the outline polygon; bounds { w, h } in metres; centroid; objects
export function sceneOf(room) {
  if (!room) return null;
  const shape = room.shape || 'rectangular';
  if (shape === 'custom') {
    const plan = room.plan;
    if (!plan || !Array.isArray(plan.walls) || !plan.walls.length) return null;
    return {
      kind: 'plan',
      segments: plan.walls.map((w) => ({ label: w.label, a: w.a, b: w.b, height_m: w.height_m, thickness_m: w.thickness_m, openings: w.openings || [] })),
      interior: (plan.interior || []).map((w) => ({ a: w.a, b: w.b, height_m: w.height_m, thickness_m: w.thickness_m, openings: w.openings || [] })),
      floor: plan.outline || [], bounds: plan.bounds, centroid: plan.centroid || polygonCentroid(plan.outline || []), objects: plan.objects || [],
      floor_m2: plan.floor_m2, length_m: plan.bounds.w, width_m: plan.bounds.h, height_m: num(room.height_m) || plan.height_m || DEFAULT_HEIGHT,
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
      openings: layout.filter((l) => l.wall === label).map((l) => ({ kind: l.opening.kind, from: l.from, to: l.to, width_m: l.opening.width_m, height_m: l.opening.height_m, leaves: l.opening.leaves, glazed: l.opening.glazed })),
    };
  });
  return {
    kind: 'outline', segments, floor: outline.points, bounds: outline.bounds, centroid: polygonCentroid(outline.points), objects: [],
    floor_m2: r2(floorAreaOf(room)), length_m: num(room.length_m), width_m: num(room.width_m), height_m: num(room.height_m) || DEFAULT_HEIGHT,
  };
}

export const SOURCE_LABEL = { measured: 'LiDAR measured', stated: 'Sizes typed in', estimated: 'Estimated from photos', unknown: 'No size yet' };
export const SOURCE_TONE = { measured: 'success', stated: 'info', estimated: 'warning', unknown: 'neutral' };
export const ROOM_TYPES = ['Living room', 'Kitchen', 'Kitchen-diner', 'Dining room', 'Bedroom', 'Double bedroom', 'Bathroom', 'En-suite', 'WC', 'Hallway', 'Landing', 'Utility', 'Office', 'Conservatory', 'Garage', 'Loft', 'Other'];
export const FLOOR_LEVELS = ['Basement', 'Ground', 'First', 'Second', 'Loft', 'Outbuilding'];
export const QUICK_FEATURES = ['Double socket', 'Single socket', 'Light switch', 'Ceiling light', 'Spotlights', 'Radiator', 'TV point', 'Extractor fan', 'Coving', 'Alcove', 'Chimney breast', 'Built-in cupboard'];
export const HAZARD_PRESETS = ['Damp / staining', 'Cracking', 'Textured ceiling (possible Artex)', 'Exposed wiring', 'Rot', 'Mould', 'Uneven floor', 'Restricted access'];
export const OPENING_DEFAULTS = { door: { width_m: 0.84, height_m: 1.98 }, window: { width_m: 1.2, height_m: 1.2 }, opening: { width_m: 0.9, height_m: 2.0 } };


// ── Which rooms a job's description is about (mirrors the server) ─────────
// A room the description never mentions needs its own work: nothing from the
// description is priced or painted in it.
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
const andList = (xs) => (xs.length <= 1 ? xs.join('') : xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1]);
export function roomKinds(text) {
  const t = String(text || '').toLowerCase();
  return ROOM_KINDS.filter(([, , re]) => re.test(t)).map(([k]) => k);
}
export function briefCoverage(brief, room) {
  const b = String(brief || '').trim();
  if (!b) return { covers: 'none', named: '' };
  if (WHOLE_HOUSE.test(b.toLowerCase())) return { covers: 'all', named: '' };
  const named = roomKinds(b);
  if (!named.length) return { covers: 'all', named: '' };
  const label = andList(named.map((k) => ROOM_KINDS.find((x) => x[0] === k)[1]));
  const mine = roomKinds(((room && room.name) || '') + ' ' + ((room && room.room_type) || ''));
  if (!mine.length) return { covers: 'unknown', named: label };
  return { covers: mine.some((k) => named.includes(k)) ? 'this' : 'other', named: label };
}

// An example of the work, for the room it is, so it reads as an example.
const WORK_EXAMPLES = {
  kitchen: 'Rip out the old kitchen, fit new units and worktops, tile the splashback, new flooring, two coats to the walls and ceiling.',
  bathroom: 'Strip out the bathroom, new suite and shower, tile the walls and floor, new extractor fan.',
  wc: 'New toilet and basin, tile the floor, two coats to the walls.',
  bedroom: 'Strip the paper, skim the walls, two coats throughout, new skirting and carpet.',
  hall: 'Two coats to the walls and ceiling, gloss the skirting and doors, new flooring.',
  landing: 'Two coats to the walls and ceiling, gloss the spindles and skirting, new stair carpet.',
  utility: 'New base units and worktop, plumb in the washing machine, tile the floor.',
};
export function workExample(room) {
  const kind = roomKinds(((room && room.name) || '') + ' ' + ((room && room.room_type) || '')).find((k) => WORK_EXAMPLES[k]);
  return 'For example: ' + (WORK_EXAMPLES[kind] || 'Strip the paper, skim the walls and ceiling, two coats throughout, new skirting, replace the two double sockets and fit spotlights.');
}
