import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link, useParams, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { apiFetch, resolveUrl } from '../utils/api';
import useDataChanged from '../hooks/useDataChanged';
import { fmtMoney2 } from '../utils/max';
import downloadFile from '../utils/downloadFile';
import { Button, Badge, EmptyState, SkeletonCard, Modal, Field, useToast } from '../ui';
import { CameraIcon, PlusIcon, TrashIcon, FileTextIcon, FileSpreadsheetIcon, LayersIcon, PoundIcon, UploadIcon, ArrowLeftIcon, ImageIcon, ExternalLinkIcon, CheckIcon, ScanIcon } from '../components/Icons';
import RoomPlanSketch from '../components/survey/RoomPlanSketch';
import FloorPlanView from '../components/survey/FloorPlanView';
import FloorScanModal from '../components/survey/FloorScan';
import { PendingScanBanner } from '../components/survey/ScanCheck';
import { lidarStatus } from '../native/roomScan';
import { pendingScans, flushPendingScans, discardPendingScan, onPendingScans } from '../native/pendingScans';
import { JobFlowSteps, usePriceJob, AddRoomModal } from '../components/jobs/JobFlow';
import { briefCoverage } from '../utils/surveyGeometry';

// ═══ One job: what needs done, its rooms, then the one next step ═══════════
// Measure another room, or price the job. MAX prices the whole job once, from
// here or from the end of any room, and the estimate opens.

const STATUS = { draft: ['neutral', 'To measure'], surveyed: ['info', 'Measured'], priced: ['success', 'Priced'] };

async function download(path, filename, toast) {
  try { await downloadFile(path, filename); }
  catch (e) { toast.error(e.message || 'Could not download.'); }
}

export default function SurveyPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  // ?add=1 (from MAX or the estimate) opens Add a room straight away;
  // &step=photos opens the new room on Photos.
  const query = new URLSearchParams(useLocation().search);
  const [adding, setAdding] = useState(query.get('add') === '1');
  const addStep = query.get('step') || '';
  const [confirmDel, setConfirmDel] = useState(false);
  const [head, setHead] = useState(null);
  const [lidar, setLidar] = useState({ available: false, floor: false });
  const [floorScan, setFloorScan] = useState(false);
  const [waiting, setWaiting] = useState(() => pendingScans({ surveyId: id }));
  const [sending, setSending] = useState(false);
  const saveTimer = useRef(null);
  const pj = usePriceJob();

  const load = useCallback(() => apiFetch('/surveys/' + id)
    .then((r) => { setData(r); setHead((h) => h || { title: r.survey.title || '', address: r.survey.address || '', customer_name: r.survey.customer_name || '', customer_email: r.survey.customer_email || '', notes: r.survey.notes || '', brief: r.survey.brief || '' }); setError(''); })
    .catch((e) => setError(e.message || 'Could not open that survey.')), [id]);
  useEffect(() => { load(); }, [load]);
  useDataChanged(load, ['surveys']);
  useEffect(() => { lidarStatus().then(setLidar).catch(() => {}); }, []);
  // Scans kept on the phone for this job (a floor scanned with no signal):
  // the rooms appear as they go up.
  useEffect(() => {
    setWaiting(pendingScans({ surveyId: id }));
    return onPendingScans((d) => {
      setWaiting(pendingScans({ surveyId: id }));
      if ((d.sent || d.roomCreated) && d.surveyId === id) load();
    });
  }, [id, load]);
  const sendWaiting = async () => {
    setSending(true);
    try {
      const r = await flushPendingScans();
      if (r.failed.length) toast.error('A scan could not be saved: ' + r.failed[0].error);
      else if (r.sent.length) toast.success(r.sent.length === 1 ? 'Scan saved.' : r.sent.length + ' scans saved.');
      else toast.show('Still no signal. The scans stay on this phone until there is.');
    } finally { setSending(false); setWaiting(pendingScans({ surveyId: id })); load(); }
  };
  const discardWaiting = async (entryId) => {
    if (!window.confirm('Delete the scan saved on this phone? It has not gone up yet, so it will be lost.')) return;
    await discardPendingScan(entryId);
    setWaiting(pendingScans({ surveyId: id }));
  };

  const editHead = (k, v) => {
    setHead((h) => ({ ...h, [k]: v }));
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      apiFetch('/surveys/' + id, { method: 'PATCH', body: JSON.stringify({ [k]: v }) }).catch((e) => toast.error(e.message || 'Could not save.'));
    }, 600);
  };

  const del = async () => {
    try { await apiFetch('/surveys/' + id, { method: 'DELETE' }); toast.success('Job deleted'); navigate('/surveys'); }
    catch (e) { toast.error(e.message || 'Could not delete.'); }
  };
  // MAX prices the whole job: the brief plus every measured room. The brief
  // goes with the request so a just-typed change is priced, not the saved one.
  const price = () => { clearTimeout(saveTimer.current); return pj.price(id, { brief: head.brief || '' }); };

  if (error) return <div className="page"><EmptyState icon={ImageIcon} title="Survey not found" body={error} action={<Button to="/surveys">All surveys</Button>} /></div>;
  if (!data || !head) return <div className="page"><SkeletonCard height={90} /><div style={{ height: 14 }} /><div className="sp-rooms"><SkeletonCard height={230} /><SkeletonCard height={230} /></div></div>;

  const { survey, rooms, totals, estimate } = data;
  const anyCapture = rooms.some((r) => r.has_capture);
  // Rooms scanned one at a time and not yet on a floor plan: offer to join them.
  const onAPlan = new Set((data.floorplans || []).flatMap((f) => f.rooms.map((r) => r.id)));
  const scanned = rooms.filter((r) => r.has_capture);
  const looseScans = scanned.filter((r) => !onAPlan.has(r.id));
  const measuredCount = rooms.filter((r) => (r.quantities || {}).complete).length;
  const canPrice = !!((head.brief || '').trim() || rooms.some((r) => r.work_wanted));
  const brief = () => {
    const lines = rooms.map((r) => {
      const q = r.quantities || {};
      return r.name + (q.complete ? ' (' + q.floor_m2 + ' m² floor, ' + q.wall_net_m2 + ' m² walls, ' + q.perimeter_m + ' m perimeter)' : '') + (r.work_wanted ? ': ' + r.work_wanted : '');
    });
    return 'Job — ' + survey.title + (survey.address ? ', ' + survey.address : '') + (head.brief ? '\nWhat needs done: ' + head.brief : '') + '\n' + lines.join('\n');
  };
  const sendParams = new URLSearchParams({ from: 'max', address: survey.address || '', brief: brief().slice(0, 2500) });

  return (
    <div className="page">
      <JobFlowSteps at={estimate ? 'send' : 'rooms'} links={estimate ? { price: '/estimates/' + estimate.id, send: '/estimates/' + estimate.id, sign: '/estimates/' + estimate.id } : {}} done={{ rooms: estimate ? true : undefined }} />
      <div className="sr-head">
        <div className="sr-head__left">
          <div className="sr-head__kicker"><Link to="/surveys"><ArrowLeftIcon size={13} /> Jobs</Link>{!!survey.visualise && <span>· Visualiser</span>}</div>
          <input className="sp-inline sp-inline--title" value={head.title} onChange={(e) => editHead('title', e.target.value)} placeholder="Job title" aria-label="Job title" />
          <div className="sp-head__row" style={{ marginTop: 4 }}>
            <input className="sp-inline sp-inline--sub" value={head.address} onChange={(e) => editHead('address', e.target.value)} placeholder="Property address" aria-label="Address" />
            <input className="sp-inline sp-inline--sub" value={head.customer_name} onChange={(e) => editHead('customer_name', e.target.value)} placeholder="Customer name" aria-label="Customer" />
            <input className="sp-inline sp-inline--sub" value={head.customer_email} onChange={(e) => editHead('customer_email', e.target.value)} placeholder="Customer email" aria-label="Customer email" type="email" />
          </div>
        </div>
        <div className="sp-actions">
          <Button variant="secondary" onClick={() => setAdding(true)}><PlusIcon size={14} color="currentColor" /> Add room</Button>
          {lidar.floor && <Button variant="secondary" onClick={() => setFloorScan(true)}><ScanIcon size={14} color="currentColor" /> Scan the whole floor</Button>}
          <Button variant="secondary" onClick={() => download('/api/surveys/' + id + '/report.pdf', (survey.title || 'survey').replace(/[^\w-]+/g, '_') + '.pdf', toast)} busyLabel="Making PDF…" disabled={!rooms.length}><FileTextIcon size={14} color="currentColor" /> Report PDF</Button>
          <Button variant="secondary" onClick={() => download('/api/surveys/' + id + '/schedule.xlsx', (survey.title || 'survey').replace(/[^\w-]+/g, '_') + '.xlsx', toast)} busyLabel="Making Excel…" disabled={!rooms.length}><FileSpreadsheetIcon size={14} color="currentColor" /> Schedule Excel</Button>
          {anyCapture && <Button variant="secondary" onClick={() => download('/api/surveys/' + id + '/plan.pdf', (survey.title || 'survey').replace(/[^\w-]+/g, '_') + '_plans.pdf', toast)} busyLabel="Drawing…"><LayersIcon size={14} color="currentColor" /> Floor plans</Button>}
          <Button variant="ghost" onClick={() => setConfirmDel(true)} aria-label="Delete job"><TrashIcon size={14} color="currentColor" /></Button>
        </div>
      </div>

      <div style={{ margin: '0 0 16px' }}>
        <Field label="What needs done" hint="The job in your words. MAX prices this, with the sizes of every room you measure">
          <textarea className="ui-textarea" rows={3} value={head.brief} onChange={(e) => editHead('brief', e.target.value)} placeholder="Strip the bathroom back, new suite, tile the floor and walls, two coats to the ceiling." />
        </Field>
      </div>

      {rooms.length > 0 && <div className="sv-totals">
        <div className="sv-total"><div className="sv-total__v">{totals.rooms}</div><div className="sv-total__k">Rooms</div></div>
        <div className="sv-total"><div className="sv-total__v">{totals.floor_m2}<small>m²</small></div><div className="sv-total__k">Floor</div></div>
        <div className="sv-total"><div className="sv-total__v">{totals.wall_net_m2}<small>m²</small></div><div className="sv-total__k">Walls net</div></div>
        <div className="sv-total"><div className="sv-total__v">{totals.perimeter_m}<small>m</small></div><div className="sv-total__k">Perimeter</div></div>
        <div className="sv-total"><div className="sv-total__v">{totals.doors}<small>/ {totals.windows}</small></div><div className="sv-total__k">Doors / windows</div></div>
        <div className="sv-total"><div className="sv-total__v">{totals.photos}</div><div className="sv-total__k">Photos</div></div>
      </div>}

      <PendingScanBanner entries={waiting} busy={sending} onRetry={sendWaiting} onDiscard={discardWaiting} />

      {(data.floorplans || []).map((f) => (
        <div key={f.group} className="sp-floor">
          <div className="sp-floor__head"><LayersIcon size={14} /> <b>{f.floor_level ? f.floor_level + ' floor' : 'Floor plan'}</b><span>{f.rooms.length} rooms {f.joined ? 'joined' : 'scanned in one go'} · {Number(f.floor_m2).toFixed(1)} m² · tap a room to open it</span><Link to={'/surveys/' + id + '/floor-plan?group=' + encodeURIComponent(f.group)}>{looseScans.length ? 'Add rooms' : 'Arrange rooms'}</Link></div>
          <FloorPlanView floor={f} onRoom={(roomId) => navigate('/surveys/' + id + '/rooms/' + roomId)} />
        </div>
      ))}
      {!(data.floorplans || []).length && scanned.length >= 2 && (
        <div className="sp-join">
          <LayersIcon size={16} />
          <span>{scanned.length} rooms are scanned. Join them into one floor plan: each room goes against the room it shares a doorway with.</span>
          <Button variant="secondary" size="sm" to={'/surveys/' + id + '/floor-plan'}>Join into a floor plan</Button>
        </div>
      )}
      {!!(data.floorplans || []).length && looseScans.length >= 2 && (
        <div className="sp-join">
          <LayersIcon size={16} />
          <span>{looseScans.length} more scanned rooms aren't on a floor plan. Join them into another floor (upstairs, say), or add them to the plan above.</span>
          <Button variant="secondary" size="sm" to={'/surveys/' + id + '/floor-plan'}>Join into a floor plan</Button>
        </div>
      )}

      <div className="sp-rooms">
        {rooms.map((r) => {
          const q = r.quantities || {};
          const [tone, label] = STATUS[r.status] || STATUS.draft;
          return (
            <Link key={r.id} to={'/surveys/' + id + '/rooms/' + r.id} className="sp-room">
              <div className="sp-room__cover">
                {r.cover_thumb ? <img src={resolveUrl(r.cover_thumb)} alt="" loading="lazy" /> : <RoomPlanSketch room={r} width={220} height={150} mini />}
                <div className="sp-room__badges">
                  <Badge tone={tone} size="sm">{label}</Badge>
                  {r.photo_count > 0 && <span className="sv-card__count" style={{ position: 'static' }}><CameraIcon size={12} color="#fff" /> {r.photo_count}</span>}
                </div>
              </div>
              <div className="sp-room__body">
                <div className="sp-room__name"><span>{r.name}</span>{r.has_capture && <Badge tone="success" size="sm" outlined>LiDAR</Badge>}</div>
                <div className="sp-room__meta">{[r.room_type, r.floor_level && r.floor_level + ' floor'].filter(Boolean).join(' · ') || 'Tap to capture'}</div>
                {q.complete ? (
                  <div className="sp-room__figs"><span><b>{q.floor_m2}</b> m²</span><span><b>{q.wall_net_m2}</b> m² walls</span><span><b>{q.doors}</b>d <b>{q.windows}</b>w</span></div>
                ) : <div className="sp-room__figs" style={{ color: 'var(--text-muted)' }}>No size yet</div>}
                {r.work_wanted ? <div className="sp-room__work">{r.work_wanted}</div>
                  : briefCoverage(head.brief, r).covers === 'other' && <div className="sp-room__work sp-room__work--none">No work yet: the job's description doesn't mention it</div>}
              </div>
            </Link>
          );
        })}
        <button type="button" className="sp-room sp-room--add" onClick={() => setAdding(true)}><PlusIcon /> {rooms.length ? 'Add another room' : 'Measure a room'}</button>
      </div>

      <div className={'jf-next' + (estimate ? ' jf-next--done' : '')}>
        <span className="jf-next__ic">{estimate ? <CheckIcon size={24} /> : <PoundIcon size={24} />}</span>
        <div>
          <div className="jf-next__kicker">{estimate ? 'Priced by MAX' : 'Next'}</div>
          <h2 className="jf-next__title">{estimate ? 'Estimate ' + estimate.quote_number + ' · ' + fmtMoney2(estimate.grand_total, estimate.currency) + ' inc VAT' : rooms.length ? 'Add another room, or price the job' : 'Measure the rooms, or price it now'}</h2>
          <p className="jf-next__sub">{estimate
            ? 'Open it to check the lines and send it to the customer. The contract follows from there. Changed the job? Price it again and MAX makes a new estimate (the old one is kept).'
            : (rooms.length ? measuredCount + ' of ' + rooms.length + ' room' + (rooms.length === 1 ? '' : 's') + ' measured. ' : 'Measuring the rooms (a LiDAR scan or the sizes) gives the best price. ') + 'MAX prices the whole job in one go from your rates.'}</p>
        </div>
        <div className="jf-next__actions">
          {estimate ? (
            <>
              <Button to={'/estimates/' + estimate.id}><ExternalLinkIcon size={14} color="currentColor" /> Open the estimate</Button>
              {user && user.maxEnabled && <Button variant="secondary" onClick={price} disabled={!canPrice || pj.pricing}><PoundIcon size={14} color="currentColor" /> Price it again</Button>}
              <Button variant="secondary" onClick={() => setAdding(true)}><PlusIcon size={14} color="currentColor" /> Add a room</Button>
            </>
          ) : (
            <>
              <Button variant="secondary" onClick={() => setAdding(true)}><CameraIcon size={14} color="currentColor" /> {rooms.length ? 'Add another room' : 'Measure a room'}</Button>
              {user && user.maxEnabled && <Button onClick={price} disabled={!canPrice || pj.pricing} title={!canPrice ? 'Say what needs done first' : undefined}><PoundIcon size={14} color="currentColor" /> Price the job</Button>}
            </>
          )}
        </div>
        {pj.result && <div style={{ gridColumn: '1 / -1' }}>{pj.card({ onRetry: price })}</div>}
        <div className="jf-next__more"><Link to={'/submit-drawings?' + sendParams.toString()}><UploadIcon size={12} /> Got drawings, or a big job? Send it to the AI QS team</Link></div>
      </div>

      <div style={{ marginTop: 16 }}>
        <Field label="Notes about the property" hint="Access, parking, the customer's priorities — anything that applies to every room">
          <textarea className="ui-textarea" rows={2} value={head.notes} onChange={(e) => editHead('notes', e.target.value)} placeholder="Parking on the drive. Customer works from home — keep noise down before 10." />
        </Field>
      </div>

      {adding && <AddRoomModal surveyId={id} step={addStep} onClose={() => setAdding(false)} taken={rooms.map((r) => r.name)} onScanFloor={lidar.floor ? () => { setAdding(false); setFloorScan(true); } : null} />}
      {floorScan && <FloorScanModal surveyId={id} taken={rooms.map((r) => r.name)} onClose={() => setFloorScan(false)} onDone={() => { setFloorScan(false); load(); }} />}
      {confirmDel && (
        <Modal title="Delete this job?" onClose={() => setConfirmDel(false)} footer={<><Button variant="secondary" onClick={() => setConfirmDel(false)}>Keep it</Button><Button variant="danger" onClick={del} busyLabel="Deleting…">Delete job</Button></>}>
          <p style={{ margin: 0, color: 'var(--text-secondary)', lineHeight: 1.5 }}>Every room, photo and note under <strong>{survey.title}</strong> goes with it. Estimates MAX has already made are kept.</p>
        </Modal>
      )}
      {pj.overlay}
    </div>
  );
}
