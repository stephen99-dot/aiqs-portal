// ═══ Joining rooms scanned on their own into one floor ═════════════════════
// The same maths as the server (surveyGeometry: turnPt, placePt): a room's own
// plan (squared up, its corner at 0,0) is turned by `angle`, then moved by
// x, y onto the floor. x' = cos·x + sin·y, y' = −sin·x + cos·y.

export function turnPt(p, angle) {
  const c = Math.cos(angle || 0); const s = Math.sin(angle || 0);
  return { x: c * p.x + s * p.y, y: -s * p.x + c * p.y };
}
export function placePt(p, pl) {
  const q = turnPt(p, pl.angle);
  return { x: q.x + (pl.x || 0), y: q.y + (pl.y || 0) };
}
export function normAngle(a) {
  let t = a % (2 * Math.PI);
  if (t <= -Math.PI) t += 2 * Math.PI;
  if (t > Math.PI) t -= 2 * Math.PI;
  return Math.abs(t) < 1e-9 ? 0 : t;
}

// Turn a placed room a quarter (or any angle) about its own middle, so it
// stays where it is on the floor.
export function turnAbout(room, pl, delta) {
  const c = room.plan.centroid || { x: 0, y: 0 };
  const at = placePt(c, pl);
  const angle = normAngle((pl.angle || 0) + delta);
  const q = turnPt(c, angle);
  return { angle, x: at.x - q.x, y: at.y - q.y };
}

// Dropped near a doorway of a room already down, facing it: put the two
// doorways together across the wall between them. Null when none is close.
export function snapAtDoor(rooms, place, id, gap = 0.1, reach = 0.6) {
  const me = rooms.get(id); const pl = place[id];
  if (!me || !pl) return null;
  let best = null;
  for (const dB of me.doorways || []) {
    const cB = placePt(dB.centre, pl); const nB = turnPt(dB.normal, pl.angle);
    for (const [oid, opl] of Object.entries(place)) {
      const other = oid !== id && rooms.get(oid);
      if (!other) continue;
      for (const dA of other.doorways || []) {
        const nA = turnPt(dA.normal, opl.angle);
        if (nA.x * nB.x + nA.y * nB.y > -0.94) continue;           // not facing each other
        if (Math.abs((dA.width || 0) - (dB.width || 0)) > 0.3) continue;
        const cA = placePt(dA.centre, opl);
        const target = { x: cA.x - nA.x * gap, y: cA.y - nA.y * gap };
        const dist = Math.hypot(target.x - cB.x, target.y - cB.y);
        if (dist <= reach && (!best || dist < best.dist)) best = { dist, dx: target.x - cB.x, dy: target.y - cB.y, name: other.name };
      }
    }
  }
  return best ? { place: { ...pl, x: pl.x + best.dx, y: pl.y + best.dy }, name: best.name } : null;
}

// The floor's extent in metres, over the rooms placed.
export function extentOf(rooms, place) {
  const pts = [];
  for (const [id, pl] of Object.entries(place)) {
    const r = rooms.get(id);
    if (!r) continue;
    for (const p of r.plan.outline && r.plan.outline.length ? r.plan.outline : r.plan.walls.flatMap((w) => [w.a, w.b])) pts.push(placePt(p, pl));
  }
  if (!pts.length) return null;
  const xs = pts.map((p) => p.x); const ys = pts.map((p) => p.y);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}
