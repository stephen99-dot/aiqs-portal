import React from 'react';

// ═══ A whole floor, every room where it really is ═══════════════════════════
// Rooms scanned one after another in one go share the phone's frame, so the
// server lays them out together (surveyGeometry.floorPlanOf). Each room's
// floor tinted, its walls with the doors and windows left open, its name and
// area in its middle. Tapping a room opens it.

export default function FloorPlanView({ floor, onRoom, height = 340 }) {
  if (!floor || !Array.isArray(floor.rooms) || !floor.rooms.length) return null;
  const W = 640;
  const pad = 22;
  const scale = Math.min((W - pad * 2) / Math.max(floor.bounds.w, 0.1), (height - pad * 2) / Math.max(floor.bounds.h, 0.1));
  const ox = (W - floor.bounds.w * scale) / 2;
  const oy = (height - floor.bounds.h * scale) / 2;
  const P = (p) => ({ x: ox + p.x * scale, y: oy + p.y * scale });
  const path = (pts) => pts.map((p, i) => (i ? 'L' : 'M') + p.x.toFixed(1) + ' ' + p.y.toFixed(1)).join(' ') + ' Z';
  return (
    <svg className="fp" viewBox={`0 0 ${W} ${height}`} width="100%" role="img" aria-label={'Plan of the floor: ' + floor.rooms.map((r) => r.name).join(', ')}>
      {floor.rooms.map((r) => {
        const pts = (r.outline || []).map(P);
        const c = P(r.centroid || { x: 0, y: 0 });
        const walls = [];
        (r.walls || []).forEach((w, i) => {
          const a = P(w.a); const b = P(w.b);
          const dx = b.x - a.x; const dy = b.y - a.y;
          const ops = (w.openings || []).slice().sort((p, q) => p.from - q.from);
          let cur = 0;
          const runs = [];
          for (const o of ops) { if (o.from > cur) runs.push([cur, o.from]); cur = Math.max(cur, o.to); }
          if (cur < 1) runs.push([cur, 1]);
          runs.forEach(([f, t], k) => walls.push(<line key={i + '-' + k} x1={a.x + dx * f} y1={a.y + dy * f} x2={a.x + dx * t} y2={a.y + dy * t} stroke="var(--text-primary)" strokeWidth={3} strokeLinecap="square" />));
          ops.filter((o) => o.kind === 'window').forEach((o, k) => walls.push(<line key={i + 'w' + k} x1={a.x + dx * o.from} y1={a.y + dy * o.from} x2={a.x + dx * o.to} y2={a.y + dy * o.to} stroke="var(--info)" strokeWidth={2} />));
        });
        const small = (r.outline || []).length >= 3 && Math.min(...pts.map((p) => p.x)) + 60 > Math.max(...pts.map((p) => p.x));
        return (
          <g key={r.id} className={'fp__room' + (onRoom ? ' fp__room--link' : '')} onClick={onRoom ? () => onRoom(r.id) : undefined} role={onRoom ? 'button' : undefined} aria-label={onRoom ? 'Open ' + r.name : undefined} tabIndex={onRoom ? 0 : undefined} onKeyDown={onRoom ? (e) => { if (e.key === 'Enter') onRoom(r.id); } : undefined}>
            {pts.length >= 3 && <path d={path(pts)} className="fp__floor" />}
            {walls}
            <text x={c.x} y={c.y - 2} textAnchor="middle" fontSize={small ? 9 : 11} fontWeight={800} fill="var(--text-primary)">{r.name}</text>
            <text x={c.x} y={c.y + 11} textAnchor="middle" fontSize={small ? 8 : 9.5} fill="var(--text-muted)" fontFamily="var(--font-mono)">{Number(r.floor_m2 || 0).toFixed(1)} m²</text>
          </g>
        );
      })}
    </svg>
  );
}
