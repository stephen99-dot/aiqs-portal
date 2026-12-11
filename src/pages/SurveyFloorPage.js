import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Link, useParams, useNavigate, useLocation } from 'react-router-dom';
import { apiFetch } from '../utils/api';
import { Button, EmptyState, SkeletonCard, useToast } from '../ui';
import { ArrowLeftIcon, LayersIcon, RotateCwIcon, RotateCcwIcon, PlusIcon, XIcon, RefreshIcon } from '../components/Icons';
import { placePt, turnAbout, snapAtDoor, extentOf } from '../utils/floorJoin';

// ═══ Join rooms scanned one at a time into one floor plan ══════════════════
// Each room was scanned on its own, so nothing says where it sits beside the
// others. Add the rooms one by one: each goes against the room it shares a
// doorway with (the server finds it). Drag a room to move it, and it snaps to
// a doorway it's dropped near. Turn it a quarter at a time. Save and the job
// page, the plans PDF and the 3D view show the floor as one.

const QUARTER = Math.PI / 2;

function viaText(room, c) {
  if (!c || !c.via) return '';
  return 'Joined at the doorway between ' + c.via.room_name + (c.via.wall ? ' (wall ' + c.via.wall + ')' : '') + ' and ' + room.name + (c.via.my_wall ? ' (wall ' + c.via.my_wall + ')' : '') + '.';
}
const bare = (c) => ({ angle: c.angle, x: c.x, y: c.y });

export default function SurveyFloorPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const group = new URLSearchParams(useLocation().search).get('group') || '';
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [place, setPlace] = useState({});
  const [sel, setSel] = useState(null);
  const [cands, setCands] = useState(null); // { id, list, i }: doorways a room could join at
  const [note, setNote] = useState('');
  const [adding, setAdding] = useState('');
  const [width, setWidth] = useState(640);
  const [frame, setFrame] = useState(null); // held still while dragging
  const wrap = useRef(null);
  const svg = useRef(null);
  const drag = useRef(null);
  const placeRef = useRef(place);
  placeRef.current = place;

  useEffect(() => {
    apiFetch('/surveys/' + id + '/floor-layout' + (group ? '?group=' + encodeURIComponent(group) : ''))
      .then((r) => {
        const p = {};
        (r.rooms || []).forEach((rm) => { if (rm.placement) p[rm.id] = rm.placement; });
        setData(r); setPlace(p); setError('');
      })
      .catch((e) => setError(e.message || 'Could not open the floor plan.'));
  }, [id, group]);

  const ready = !!data;
  useEffect(() => {
    const el = wrap.current;
    if (!el) return undefined;
    setWidth(Math.max(280, Math.round(el.clientWidth || 640)));
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver((entries) => { const w = entries[0] && entries[0].contentRect.width; if (w) setWidth(Math.max(280, Math.round(w))); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ready]);

  const rooms = useMemo(() => new Map(((data && data.rooms) || []).map((r) => [r.id, r])), [data]);
  const H = Math.max(300, Math.min(520, Math.round(width * 0.7)));
  const live = useMemo(() => {
    const e = extentOf(rooms, place) || { minX: 0, minY: 0, maxX: 4, maxY: 4 };
    const pad = 30;
    const w = Math.max(e.maxX - e.minX, 2); const h = Math.max(e.maxY - e.minY, 2);
    const scale = Math.min(90, (width - pad * 2) / w, (H - pad * 2) / h);
    return { scale, ox: width / 2 - ((e.minX + e.maxX) / 2) * scale, oy: H / 2 - ((e.minY + e.maxY) / 2) * scale };
  }, [rooms, place, width, H]);
  const fr = frame || live;
  const P = (p) => ({ x: fr.ox + p.x * fr.scale, y: fr.oy + p.y * fr.scale });

  if (error) return <div className="page"><EmptyState icon={LayersIcon} title="Floor plan not found" body={error} action={<Button to={'/surveys/' + id}>Back to the job</Button>} /></div>;
  if (!data) return <div className="page"><SkeletonCard height={70} /><div style={{ height: 14 }} /><SkeletonCard height={380} /></div>;

  const all = data.rooms || [];
  const placedIds = Object.keys(place).filter((rid) => rooms.has(rid));
  const waiting = all.filter((r) => !place[r.id]);
  const selRoom = sel && place[sel] ? rooms.get(sel) : null;

  if (all.length < 2) {
    return (
      <div className="page">
        <EmptyState icon={LayersIcon} title="Scan two rooms first" body="Joining makes one floor plan from rooms scanned with LiDAR. Scan at least two rooms on this job, then come back." action={<Button to={'/surveys/' + id}>Back to the job</Button>} />
      </div>
    );
  }

  // ── Moving rooms ──
  const settle = (rid, pl, base) => {
    const next = { ...(base || placeRef.current), [rid]: pl };
    const s = snapAtDoor(rooms, next, rid, data.wall_gap_m || 0.1);
    if (s) { next[rid] = s.place; setNote(rooms.get(rid).name + ' snapped to the doorway of ' + s.name + '.'); }
    setPlace(next);
    return !!s;
  };
  const toSvg = (e) => {
    const el = svg.current; const m = el && el.getScreenCTM();
    if (!m) return null;
    const pt = el.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
    return pt.matrixTransform(m.inverse());
  };
  const onDown = (rid) => (e) => {
    if (e.button) return;
    const q = toSvg(e);
    if (!q) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) { /* not every browser */ }
    drag.current = { id: rid, start: q, from: place[rid], last: place[rid], scale: live.scale, moved: false };
    setFrame(live);
    setSel(rid);
  };
  const onMove = (e) => {
    const d = drag.current;
    if (!d) return;
    const q = toSvg(e);
    if (!q) return;
    const dx = q.x - d.start.x; const dy = q.y - d.start.y;
    if (!d.moved && Math.hypot(dx, dy) < 3) return;
    d.moved = true;
    d.last = { ...d.from, x: d.from.x + dx / d.scale, y: d.from.y + dy / d.scale };
    setPlace((p) => ({ ...p, [d.id]: d.last }));
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    setFrame(null);
    if (!d || !d.moved) return;
    setCands(null);
    if (!settle(d.id, d.last, { ...placeRef.current, [d.id]: d.last })) setNote('');
  };
  const onKey = (rid) => (e) => {
    const step = e.shiftKey ? 0.25 : 0.05;
    const mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSel(rid); return; }
    if (!mv) return;
    e.preventDefault();
    setSel(rid); setCands(null);
    setPlace((p) => ({ ...p, [rid]: { ...p[rid], x: p[rid].x + mv[0], y: p[rid].y + mv[1] } }));
  };
  const turn = (delta) => {
    if (!selRoom) return;
    setCands(null);
    if (!settle(sel, turnAbout(selRoom, place[sel], delta))) setNote('');
  };
  const nextDoorway = () => {
    if (!cands || cands.id !== sel || cands.list.length < 2) return;
    const i = (cands.i + 1) % cands.list.length;
    setCands({ ...cands, i });
    setPlace((p) => ({ ...p, [cands.id]: bare(cands.list[i]) }));
    setNote(viaText(rooms.get(cands.id), cands.list[i]));
  };
  const takeOff = () => {
    if (!selRoom) return;
    setPlace((p) => { const n = { ...p }; delete n[sel]; return n; });
    setNote(selRoom.name + ' is off the plan.');
    setSel(null); setCands(null);
  };
  const addRoom = async (r) => {
    setAdding(r.id);
    try {
      const placed = Object.entries(placeRef.current).filter(([rid]) => rooms.has(rid)).map(([rid, pl]) => ({ id: rid, ...pl }));
      if (!placed.length) {
        setPlace({ [r.id]: { angle: 0, x: 0, y: 0 } });
        setCands(null);
        setNote(r.name + ' is down. Now add the room next to it.');
      } else {
        const out = await apiFetch('/surveys/' + id + '/floor-layout/suggest', { method: 'POST', body: JSON.stringify({ room_id: r.id, placed }) });
        const list = (out.candidates || []).filter((c) => c.via);
        if (list.length) {
          setPlace((p) => ({ ...p, [r.id]: bare(list[0]) }));
          setCands({ id: r.id, list, i: 0 });
          setNote(viaText(r, list[0]));
        } else {
          const e = extentOf(rooms, placeRef.current) || { maxX: 0, minY: 0 };
          setPlace((p) => ({ ...p, [r.id]: { angle: 0, x: e.maxX + 0.6, y: e.minY } }));
          setCands(null);
          setNote('No doorway ' + r.name + ' shares with these rooms was found, so it is beside them. Drag it into place and turn it to fit.');
        }
      }
      setSel(r.id);
    } catch (e) { toast.error(e.message || 'Could not place that room.'); }
    setAdding('');
  };
  const save = async () => {
    const list = placedIds.map((rid) => ({ id: rid, ...place[rid] }));
    try {
      const out = await apiFetch('/surveys/' + id + '/floor-layout', { method: 'PUT', body: JSON.stringify({ group: data.group, rooms: list }) });
      toast.success(out.group ? 'Floor plan saved' : 'Floor plan taken apart');
      navigate('/surveys/' + id);
    } catch (e) { toast.error(e.message || 'Could not save the floor plan.'); }
  };

  // ── Drawing ──
  const path = (pts) => pts.map((p, i) => (i ? 'L' : 'M') + p.x.toFixed(1) + ' ' + p.y.toFixed(1)).join(' ') + ' Z';
  const drawRoom = (r) => {
    const pl = place[r.id];
    const at = (p) => P(placePt(p, pl));
    const outline = (r.plan.outline || []).map(at);
    const marks = [];
    r.plan.walls.forEach((w, i) => {
      const a = at(w.a); const b = at(w.b);
      const dx = b.x - a.x; const dy = b.y - a.y;
      const ops = (w.openings || []).slice().sort((p, q) => p.from - q.from);
      let cur = 0;
      const runs = [];
      for (const o of ops) { if (o.from > cur) runs.push([cur, o.from]); cur = Math.max(cur, o.to); }
      if (cur < 1) runs.push([cur, 1]);
      runs.forEach(([f, t], k) => marks.push(<line key={'w' + i + '-' + k} x1={a.x + dx * f} y1={a.y + dy * f} x2={a.x + dx * t} y2={a.y + dy * t} className="fj-wall" />));
      ops.forEach((o, k) => marks.push(<line key={'o' + i + '-' + k} x1={a.x + dx * o.from} y1={a.y + dy * o.from} x2={a.x + dx * o.to} y2={a.y + dy * o.to} className={o.kind === 'window' ? 'fj-window' : 'fj-door'} />));
    });
    const c = at(r.plan.centroid || { x: 0, y: 0 });
    const xs = outline.map((p) => p.x);
    const small = outline.length >= 3 && Math.max(...xs) - Math.min(...xs) < 70;
    const on = sel === r.id;
    return (
      <g key={r.id} className={'fj-room' + (on ? ' fj-room--on' : '')} onPointerDown={onDown(r.id)} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
        tabIndex={0} role="button" aria-label={r.name + (on ? ', selected. Arrow keys move it.' : '. Select to move or turn it.')} onKeyDown={onKey(r.id)}>
        {outline.length >= 3 && <path d={path(outline)} className="fj-floor" />}
        {marks}
        <text x={c.x} y={c.y - 2} textAnchor="middle" className="fj-name" fontSize={small ? 9 : 12}>{r.name}</text>
        <text x={c.x} y={c.y + (small ? 9 : 12)} textAnchor="middle" className="fj-area" fontSize={small ? 8 : 10}>{Number(r.plan.floor_m2 || 0).toFixed(1)} m²</text>
      </g>
    );
  };
  // A scale bar, bottom left: 1 m, or 5 m on a big floor.
  const barM = fr.scale >= 25 ? 1 : 5;
  const bar = barM * fr.scale;

  const canSave = placedIds.length >= 2 || !!data.group;
  const title = data.floor_level ? data.floor_level + ' floor plan' : 'Floor plan';
  return (
    <div className="page">
      <div className="sr-head">
        <div className="sr-head__left">
          <div className="sr-head__kicker"><Link to={'/surveys/' + id}><ArrowLeftIcon size={13} /> {data.title || 'Job'}</Link>{data.address && data.address !== data.title && <span>· {data.address}</span>}</div>
          <h1 className="fj-title">{title}</h1>
          <p className="fj-lead">Join rooms you scanned one at a time. Add a room and it goes against the room it shares a doorway with. Drag a room to move it (it snaps to a doorway when it's close), or turn it with the arrows.</p>
        </div>
        <div className="sp-actions">
          <Button variant="secondary" to={'/surveys/' + id}>Cancel</Button>
          <Button onClick={save} disabled={!canSave} busyLabel="Saving…">Save floor plan</Button>
        </div>
      </div>

      <div className="fj">
        <div className="fj-board">
          <div className="fj-canvas" ref={wrap}>
            {placedIds.length ? (
              <svg ref={svg} viewBox={`0 0 ${width} ${H}`} width="100%" height={H} role="group" aria-label={'Floor plan: ' + placedIds.map((rid) => rooms.get(rid).name).join(', ')} onPointerDown={(e) => { if (e.target === svg.current) { setSel(null); setCands(null); } }}>
                {placedIds.filter((rid) => rid !== sel).map((rid) => drawRoom(rooms.get(rid)))}
                {selRoom && drawRoom(selRoom)}
                <g className="fj-bar" aria-hidden="true">
                  <line x1={12} y1={H - 14} x2={12 + bar} y2={H - 14} />
                  <text x={12} y={H - 20} fontSize={10}>{barM} m</text>
                </g>
              </svg>
            ) : (
              <div className="fj-empty" style={{ height: H }}><LayersIcon size={22} /><b>Start with any room</b><span>Tap a room below to put it down, then add the rooms next to it.</span></div>
            )}
          </div>
          <div className="fj-tools" aria-live="polite">
            {selRoom ? (
              <>
                <b className="fj-tools__name">{selRoom.name}</b>
                <Button variant="secondary" size="sm" onClick={() => turn(QUARTER)} aria-label={'Turn ' + selRoom.name + ' anticlockwise'}><RotateCcwIcon size={14} color="currentColor" /> Turn left</Button>
                <Button variant="secondary" size="sm" onClick={() => turn(-QUARTER)} aria-label={'Turn ' + selRoom.name + ' clockwise'}><RotateCwIcon size={14} color="currentColor" /> Turn right</Button>
                {cands && cands.id === sel && cands.list.length > 1 && <Button variant="secondary" size="sm" onClick={nextDoorway}><RefreshIcon size={14} color="currentColor" /> Another doorway ({cands.i + 1}/{cands.list.length})</Button>}
                <Button variant="ghost" size="sm" onClick={takeOff}><XIcon size={14} color="currentColor" /> Take off the plan</Button>
              </>
            ) : <span className="fj-tools__hint">{placedIds.length ? 'Tap a room on the plan to move or turn it.' : ''}</span>}
          </div>
          {note && <p className="fj-note">{note}</p>}
        </div>

        <div className="fj-side">
          <div className="fj-list">
            <div className="fj-list__head">On this plan <span>{placedIds.length}</span></div>
            {placedIds.length ? placedIds.map((rid) => {
              const r = rooms.get(rid);
              return <button key={rid} type="button" className={'fj-chip' + (sel === rid ? ' fj-chip--on' : '')} onClick={() => setSel(rid)}><b>{r.name}</b><span>{Number(r.plan.floor_m2 || 0).toFixed(1)} m²</span></button>;
            }) : <p className="fj-list__none">No rooms yet.</p>}
          </div>
          <div className="fj-list">
            <div className="fj-list__head">Rooms to add <span>{waiting.length}</span></div>
            {waiting.length ? waiting.map((r) => (
              <button key={r.id} type="button" className="fj-chip fj-chip--add" onClick={() => addRoom(r)} disabled={!!adding}>
                <PlusIcon size={14} />
                <b>{adding === r.id ? 'Placing…' : r.name}</b>
                <span>{Number(r.plan.floor_m2 || 0).toFixed(1)} m²{r.other_floor ? ' · on ' + r.other_floor + ', adding moves it here' : ''}</span>
              </button>
            )) : <p className="fj-list__none">Every scanned room is on the plan.</p>}
          </div>
          {!canSave && <p className="fj-list__none">Put at least two rooms on the plan to save it.</p>}
          {data.group && placedIds.length < 2 && <p className="fj-list__none">With fewer than two rooms on it, saving takes this floor plan apart.</p>}
        </div>
      </div>
    </div>
  );
}
