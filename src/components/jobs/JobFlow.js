import React, { useState, useCallback } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { apiFetch } from '../../utils/api';
import { fmtMoney2 } from '../../utils/max';
import { Button, Modal, Field, Input, useToast } from '../../ui';
import { CheckIcon, PlusIcon, UploadIcon, AlertTriangleIcon, PoundIcon } from '../Icons';
import { ROOM_TYPES, FLOOR_LEVELS } from '../../utils/surveyGeometry';
import '../../styles/jobFlow.css';

// ═══ The one way to price a job ══════════════════════════════════════════════
// Job → Rooms → Price → Send → Contract. Every page on the way shows where the
// builder is (JobFlowSteps), the job is priced once, as a whole, from one
// place (usePriceJob), and rooms are added from one sheet (AddRoomModal).

export const FLOW = [['job', 'Job'], ['rooms', 'Rooms'], ['price', 'Price'], ['send', 'Send'], ['sign', 'Contract']];

// at: the step the builder is on. done: { key: true } for steps finished out
// of order (rooms skipped still counts as done once it is priced). links:
// { key: path } makes a finished step a link back to it.
export function JobFlowSteps({ at, done = {}, links = {} }) {
  const idx = FLOW.findIndex(([k]) => k === at);
  return (
    <ol className="jf" aria-label="Steps to price a job">
      {FLOW.map(([k, label], i) => {
        const finished = k !== at && (done[k] != null ? !!done[k] : i < idx);
        const body = <><i>{finished ? <CheckIcon size={11} color="currentColor" /> : i + 1}</i><span>{label}</span></>;
        return (
          <li key={k} className={'jf__step' + (k === at ? ' jf__step--on' : '') + (finished ? ' jf__step--done' : '')} aria-current={k === at ? 'step' : undefined}>
            {links[k] && k !== at ? <Link to={links[k]}>{body}</Link> : body}
          </li>
        );
      })}
    </ol>
  );
}

const PRICING_LINES = ['Reading what needs done…', 'Taking off the quantities…', 'Pricing every line from your rates…', 'Adding your margins and VAT…'];

// Price the whole job: the description plus every room's quantities. A priced
// job opens its estimate; over the small-job limit, or a failure, leaves a card
// on the page (render `card`) with what to do next.
export function usePriceJob() {
  const navigate = useNavigate();
  const toast = useToast();
  const [busy, setBusy] = useState(null);
  const [result, setResult] = useState(null);

  const price = useCallback(async (surveyId, body, opts = {}) => {
    let n = 0;
    setResult(null);
    setBusy({ title: 'MAX is pricing the job', line: PRICING_LINES[0] });
    const tick = setInterval(() => { n = (n + 1) % PRICING_LINES.length; setBusy((b) => (b ? { ...b, line: PRICING_LINES[n] } : b)); }, 2600);
    try {
      const r = await apiFetch('/surveys/' + surveyId + '/price', { method: 'POST', body: JSON.stringify(body || {}) });
      const res = r.result || {};
      if (res.estimate_created && res.estimate_id) {
        clearInterval(tick);
        setBusy(null);
        toast.success('Priced at ' + fmtMoney2(res.price_ex_vat, res.currency) + ' ex VAT. Check the lines, then send it.');
        navigate('/estimates/' + res.estimate_id, opts.replace ? { replace: true } : undefined);
        return { ...res, estimate_card: (r.cards || []).find((c) => c && c.type === 'estimate') || null };
      }
      setResult({ ...res, card: (r.cards && r.cards[0]) || null, surveyId });
    } catch (e) {
      setResult({ error: e.message || 'MAX could not price it just now.', surveyId });
    }
    clearInterval(tick);
    setBusy(null);
    return null;
  }, [navigate, toast]);

  const overlay = busy ? (
    <div className="sr-busy" role="status" aria-live="polite"><div className="sr-busy__card"><div className="sr-busy__ring" /><div className="sr-busy__title">{busy.title}</div><div className="sr-busy__sub">{busy.line}</div></div></div>
  ) : null;

  const card = (extra = {}) => (result ? <PriceResultCard result={result} onDismiss={() => setResult(null)} onRetry={extra.onRetry} showJob={extra.showJob} /> : null);

  return { price, pricing: !!busy, overlay, card, result };
}

function PriceResultCard({ result, onDismiss, onRetry, showJob }) {
  if (result.over_limit) {
    return (
      <div className="sr-price sr-price--warn jf-result">
        <div className="sr-price__eyebrow">Over the small-job limit</div>
        <div className="sr-price__big">{fmtMoney2(result.rough_price_ex_vat, result.currency)}<small>rough, ex VAT</small></div>
        <div className="sr-price__text">MAX prices jobs up to {fmtMoney2(result.limit_gbp)}. The job is saved. Send it to the AI QS team for a full take-off from drawings.</div>
        <div className="sr-price__row">
          {result.card && result.card.submit_path && <Button size="sm" to={result.card.submit_path}><UploadIcon size={13} color="currentColor" /> Send to the AI QS team</Button>}
          {showJob && result.surveyId && <Button size="sm" variant="secondary" to={'/surveys/' + result.surveyId}>Open the job</Button>}
          <Button size="sm" variant="ghost" onClick={onDismiss}>Dismiss</Button>
        </div>
      </div>
    );
  }
  return (
    <div className="sr-price sr-price--warn jf-result">
      <div className="sr-price__eyebrow"><AlertTriangleIcon size={12} /> Not priced</div>
      <div className="sr-price__text">{result.error || 'MAX could not price it just now.'}{showJob && result.surveyId ? ' The job is saved.' : ''}</div>
      <div className="sr-price__row">
        {onRetry && <Button size="sm" onClick={onRetry}><PoundIcon size={13} color="currentColor" /> Try again</Button>}
        {showJob && result.surveyId && <Button size="sm" variant="secondary" to={'/surveys/' + result.surveyId}>Open the job</Button>}
        <Button size="sm" variant="ghost" onClick={onDismiss}>Dismiss</Button>
      </div>
    </div>
  );
}

// Add a room to a job and open it. The same sheet from the job page and from
// the end of each room.
// onScanFloor: offered on phones that can scan a whole floor in one go (the
// job page passes it; it opens FloorScanModal there).
export function AddRoomModal({ surveyId, onClose, taken = [], step = '', onScanFloor }) {
  const navigate = useNavigate();
  const toast = useToast();
  const [name, setName] = useState('');
  const [type, setType] = useState('');
  const [floor, setFloor] = useState('Ground');
  const add = async () => {
    let n = name.trim() || type || '';
    // Two bedrooms become "Bedroom" and "Bedroom 2", not two the same.
    if (n && !name.trim() && taken.includes(n)) { let i = 2; while (taken.includes(n + ' ' + i)) i += 1; n = n + ' ' + i; }
    try {
      const r = await apiFetch('/surveys/' + surveyId + '/rooms', { method: 'POST', body: JSON.stringify({ name: n || undefined, room_type: type, floor_level: floor }) });
      onClose();
      navigate('/surveys/' + surveyId + '/rooms/' + r.room.id + (step ? '?step=' + encodeURIComponent(step) : ''));
    } catch (e) { toast.error(e.message || 'Could not add the room.'); }
  };
  return (
    <Modal title="Add a room" onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={add} busyLabel="Adding…"><PlusIcon size={14} color="currentColor" /> Add and measure it</Button></>}>
      <div className="sr-chips" style={{ marginBottom: 12 }}>
        {ROOM_TYPES.map((t) => <button key={t} type="button" className={'sr-chip' + (type === t ? ' sr-chip--on' : '')} onClick={() => setType(t)}>{t}</button>)}
      </div>
      <div className="sr-fields">
        <Field label="Name" hint="e.g. Back bedroom"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder={type || 'Room'} /></Field>
        <Field label="Floor"><select className="ui-select" value={floor} onChange={(e) => setFloor(e.target.value)}>{FLOOR_LEVELS.map((f) => <option key={f}>{f}</option>)}</select></Field>
      </div>
      {onScanFloor && <button type="button" className="sr-link" style={{ marginTop: 12 }} onClick={onScanFloor}>Or scan the whole floor in one go, room after room</button>}
    </Modal>
  );
}
