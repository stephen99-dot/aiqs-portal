import React, { useState, useEffect, useRef } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../utils/api';
import useMaxVoice from '../hooks/useMaxVoice';
import { lidarStatus } from '../native/roomScan';
import { canShowPurchases } from '../utils/purchases';
import { Button, Input, Field, PageHeader, useToast } from '../ui';
import MaxUpsell from '../components/max/MaxUpsell';
import AddressFinder from '../components/AddressFinder';
import { JobFlowSteps, usePriceJob } from '../components/jobs/JobFlow';
import { ROOM_TYPES } from '../utils/surveyGeometry';
import { MicIcon, MicOffIcon, ArrowRightIcon, ArrowLeftIcon, ScanIcon, ImageIcon, PoundIcon, CheckIcon, MeasureIcon } from '../components/Icons';

// ═══ Price a job — the one way in ════════════════════════════════════════════
// Where is it, what needs done, and do you want to measure the rooms (with
// LiDAR when the phone has it)? Nothing is saved until the last answer, so
// going back costs nothing. Then either the first room opens on its Measure
// step — each room ends with "add another room" or "price the job" — or MAX
// prices the description straight away and the estimate opens.

const STEPS = [['where', 'The job'], ['what', "What's needed"], ['measure', 'Measure']];
const JOB_IDEAS = [
  'Full bathroom refit: strip out, new suite, tile the floor and walls',
  'Skim the walls and ceiling, two coats throughout, new skirting',
  'Rear patio in porcelain, taking up the old slabs',
  'Rip out the kitchen, fit the new units, tile the splashback',
  'Replace the windows with uPVC and make good',
];
const FIRST_ROOMS = ['Kitchen', 'Bathroom', 'Living room', 'Bedroom', 'Hallway', 'En-suite', 'Office', 'Loft'];
const emailOk = (e) => !e.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());

export default function NewJobPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const startBrief = new URLSearchParams(location.search).get('brief') || '';
  const [step, setStep] = useState('where');
  const [address, setAddress] = useState('');
  const [customer, setCustomer] = useState('');
  const [email, setEmail] = useState('');
  const [brief, setBrief] = useState(startBrief.slice(0, 2000));
  const [choice, setChoice] = useState(null);     // 'scan' | 'measure' | 'price' (null: the recommended one)
  const [showFinished, setShowFinished] = useState(true);
  const [room, setRoom] = useState('');
  const [starting, setStarting] = useState(false);
  const [job, setJob] = useState(null);           // made once, so a retry does not make another
  const [lidar, setLidar] = useState({ available: false, reason: '' });
  const briefRef = useRef(null);
  // Dictating a description: pauses to think are fine; it stops after 8 seconds' quiet, or a tap.
  const voice = useMaxVoice({ silenceMs: 8000, onFinal: (t) => setBrief((b) => (b.trim() ? b.trim() + ' ' + t : t)), onError: (m) => toast.error(m) });
  const pj = usePriceJob();

  useEffect(() => { lidarStatus().then(setLidar).catch(() => {}); }, []);
  useEffect(() => { if (step === 'what' && briefRef.current) briefRef.current.focus(); }, [step]);
  // The support bubble would sit on the pinned bar on a phone (styles.css hides it for this class).
  useEffect(() => { document.body.classList.add('sr-capturing'); return () => document.body.classList.remove('sr-capturing'); }, []);

  if (!user) return null;
  if (!user.maxEnabled) {
    return (
      <div className="page nj">
        <PageHeader title="Price a job" subtitle="Say where it is and what needs done, measure the rooms if you want to, and MAX prices it from your rates." />
        <MaxUpsell variant="max" />
      </div>
    );
  }

  const visualiser = !!(user.visualiserEnabled);
  const pick = choice || (lidar.available ? 'scan' : 'measure');
  const measuring = pick === 'scan' || pick === 'measure';
  const stepIdx = STEPS.findIndex(([k]) => k === step);
  const options = [
    lidar.available ? { key: 'scan', Icon: ScanIcon, badge: 'Best', title: 'Yes, scan the rooms with LiDAR', sub: 'One room at a time: stand in the doorway and walk round it with your phone. The walls, doors and windows are measured for you and the plan draws itself.' } : null,
    { key: 'measure', Icon: MeasureIcon, badge: lidar.available ? null : 'Best', title: lidar.available ? 'Yes, type the sizes in' : 'Yes, measure the rooms', sub: lidar.available ? 'Length, width and ceiling height for each room.' : 'Type the length, width and ceiling height of each room. On an iPhone Pro or iPad Pro the app scans them with LiDAR instead.' },
    { key: 'price', Icon: PoundIcon, title: 'No, price it from the description', sub: 'Quickest. MAX prices what you\'ve said and states the sizes it assumed. You can add rooms later and price it again.' },
  ].filter(Boolean);

  const ensureJob = async () => {
    if (job) return job;
    const s = await apiFetch('/surveys', { method: 'POST', body: JSON.stringify({ title: address.trim(), address: address.trim(), customer_name: customer.trim(), customer_email: email.trim(), brief: brief.trim(), visualise: measuring && visualiser && showFinished ? 1 : 0 }) });
    setJob(s);
    return s;
  };

  // Measuring: the job and its first room, then that room's Measure step.
  const startRooms = async () => {
    const name = room.trim() || 'Room 1';
    setStarting(true);
    try {
      const s = await ensureJob();
      const r = await apiFetch('/surveys/' + s.id + '/rooms', { method: 'POST', body: JSON.stringify({ name, room_type: ROOM_TYPES.includes(name) ? name : '' }) });
      navigate('/surveys/' + s.id + '/rooms/' + r.room.id, { replace: true });
    } catch (e) { setStarting(false); toast.error(e.message || 'Could not start the job.'); }
  };
  // No measuring: the job, then MAX prices it and the estimate opens.
  const priceNow = async () => {
    let s;
    try { s = await ensureJob(); } catch (e) { toast.error(e.message || 'Could not save the job.'); return; }
    await pj.price(s.id, {}, { replace: true });
  };

  return (
    <div className="page nj">
      <JobFlowSteps at={step === 'measure' ? 'rooms' : 'job'} />
      <div className="nj__head">
        <Link to="/surveys" className="nj__back"><ArrowLeftIcon size={13} /> Jobs</Link>
        <span className="nj__count">Question {stepIdx + 1} of {STEPS.length} · {STEPS[stepIdx][1]}</span>
      </div>

      {step === 'where' && (
        <section className="nj__card">
          <h1 className="nj__q">Where's the job?</h1>
          <p className="nj__sub">The address, or a name for it if you don't have the address yet. Put the postcode in and the address fills itself.</p>
          <Field label="Address or job name"><Input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="12 Hill Street, Leeds LS1 4AB" autoFocus onKeyDown={(e) => { if (e.key === 'Enter' && address.trim()) { e.preventDefault(); setStep('what'); } }} /></Field>
          <AddressFinder value={address} onPick={(a) => setAddress(a)} />
          <div className="sr-fields">
            <Field label="Customer" hint="Optional. It goes on the estimate and the contract"><Input value={customer} onChange={(e) => setCustomer(e.target.value)} placeholder="Mrs Patel" /></Field>
            <Field label="Customer's email" hint="Optional. For sending the estimate" error={emailOk(email) ? undefined : 'That email doesn\'t look right'}><Input type="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" /></Field>
          </div>
          <div className="nj__bar nj__bar--end"><Button onClick={() => setStep('what')} disabled={!address.trim() || !emailOk(email)}>Next <ArrowRightIcon size={14} color="currentColor" /></Button></div>
        </section>
      )}

      {step === 'what' && (
        <section className="nj__card">
          <h1 className="nj__q">What needs done?</h1>
          <p className="nj__sub">Say it like you'd say it to a mate: the rooms, the work, anything that affects the price. This is what MAX prices, from your rates.</p>
          <div className="sr-compose" style={{ gridTemplateColumns: '1fr auto' }}>
            <textarea ref={briefRef} className="ui-textarea nj__brief" rows={5} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder="Strip the bathroom back, new suite, tile the floor and walls to the ceiling, two coats to the ceiling." />
            {voice.supported && <button type="button" className={'sr-mic' + (voice.listening ? ' sr-mic--on' : '') + (voice.transcribing ? ' sr-mic--busy' : '')} onClick={() => (voice.listening ? voice.stopListening() : voice.startListening())} aria-label="Say what needs done" title="Say it">{voice.listening ? <MicOffIcon size={18} /> : <MicIcon size={18} />}</button>}
          </div>
          {voice.listening && <div className="sr-interim">{voice.interim || 'Listening… take your time, tap the mic when you\'re done.'}</div>}
          {voice.transcribing && <div className="sr-interim">Writing that down…</div>}
          {!brief.trim() && (
            <div className="nj__ideas">
              <span>Or start from one of these</span>
              <div className="sr-chips">{JOB_IDEAS.map((t) => <button key={t} type="button" className="sr-chip" onClick={() => { setBrief(t); if (briefRef.current) briefRef.current.focus(); }}>{t}</button>)}</div>
            </div>
          )}
          <div className="nj__bar">
            <Button variant="secondary" onClick={() => setStep('where')}><ArrowLeftIcon size={14} color="currentColor" /> Back</Button>
            <Button onClick={() => setStep('measure')} disabled={brief.trim().length < 8}>Next <ArrowRightIcon size={14} color="currentColor" /></Button>
          </div>
        </section>
      )}

      {step === 'measure' && (
        <section className="nj__card">
          <h1 className="nj__q">Measure the rooms?</h1>
          <p className="nj__sub">MAX prices best from real sizes. Measure each room, then price the whole job in one go. Or skip it and price from what you've said.</p>
          <div className="nj-opts" role="radiogroup" aria-label="Measure the rooms">
            {options.map((o) => (
              <button key={o.key} type="button" role="radio" aria-checked={pick === o.key} className={'nj-opt' + (pick === o.key ? ' nj-opt--on' : '')} onClick={() => setChoice(o.key)}>
                <span className="nj-opt__ic"><o.Icon size={22} /></span>
                <span className="nj-opt__body"><span className="nj-opt__title">{o.title}{o.badge && <em>{o.badge}</em>}</span><span className="nj-opt__sub">{o.sub}</span></span>
                <span className="nj-opt__tick"><CheckIcon size={14} color="currentColor" /></span>
              </button>
            ))}
          </div>
          {measuring && (
            <div className="nj__rooms">
              <div className="ui-field__label">Which room first?</div>
              <div className="sr-chips">{FIRST_ROOMS.map((r) => <button key={r} type="button" className={'sr-chip' + (room === r ? ' sr-chip--on' : '')} onClick={() => setRoom(r)}>{r}</button>)}</div>
              <Input value={room} onChange={(e) => setRoom(e.target.value)} placeholder="Or type a name, like Back bedroom" list="nj-room-types" />
              <datalist id="nj-room-types">{ROOM_TYPES.map((t) => <option key={t} value={t} />)}</datalist>
              <p className="nj__hint"><ScanIcon size={13} /> <span><b>One room at a time.</b> {pick === 'scan' ? 'Scan' : 'Measure'} it, add its photos, then add the next room or price the job.</span></p>
              {visualiser && (
                <label className="jf-toggle"><input type="checkbox" checked={showFinished} onChange={(e) => setShowFinished(e.target.checked)} /><span><b>Show the customer the finished room</b>Photograph each room on its own: the Visualiser paints the new work onto one room's photo at a time, for the report and the estimate.</span></label>
              )}
            </div>
          )}
          {!visualiser && measuring && canShowPurchases() && <p className="nj__note"><ImageIcon size={14} /><span>Want to show the customer the finished room before you start? That's the Visualiser, in <Link to="/upgrade?plan=max_visualiser">MAX + Visualiser</Link>.</span></p>}
          {pj.card({ showJob: true, onRetry: priceNow })}
          <div className="nj__bar">
            <Button variant="secondary" onClick={() => setStep('what')} disabled={!!job}><ArrowLeftIcon size={14} color="currentColor" /> Back</Button>
            {measuring
              ? <Button onClick={startRooms} disabled={starting}>{pick === 'scan' ? <ScanIcon size={14} color="currentColor" /> : <MeasureIcon size={14} color="currentColor" />} {pick === 'scan' ? 'Scan' : 'Measure'} {room.trim() || 'the first room'}</Button>
              : <Button onClick={priceNow} disabled={pj.pricing}><PoundIcon size={14} color="currentColor" /> Price the job</Button>}
          </div>
        </section>
      )}

      {pj.overlay}
    </div>
  );
}
