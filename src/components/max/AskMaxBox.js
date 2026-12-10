import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { openMax, fmtMoney0 } from '../../utils/max';
import MaxCharacter from './MaxCharacter';
import MaxUpsell from './MaxUpsell';
import { ArrowRightIcon, MicIcon, ScanIcon } from '../Icons';

// ═══ Price a job — the box at the top of the dashboard ══════════════════════
// The one way to price: say what needs done and the Price a job flow opens
// with it filled in (where it is, measure the rooms, then MAX prices it).
// Questions that are not a price still go to MAX, from the link underneath.

const IDEAS = [
  'Full bathroom refit, tile the floor and walls',
  'Rear patio in porcelain, taking up the old slabs',
  'Skim and paint the lounge, new skirting',
];

export default function AskMaxBox() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const limits = user && user.maxLimits;

  if (!user) return null;
  // Without MAX the box is the package itself: what it is and where to get it
  // (and, inside the app, nothing — see MaxUpsell).
  if (!user.maxEnabled) return user.role === 'admin' ? null : <MaxUpsell variant="max" />;

  const start = (t) => navigate('/jobs/new' + (t && t.trim() ? '?brief=' + encodeURIComponent(t.trim().slice(0, 2000)) : ''));
  const go = (e) => { if (e) e.preventDefault(); start(text); };

  return (
    <form className="askmax" onSubmit={go} data-tour="ask-max">
      <div className="askmax__head">
        <MaxCharacter size={44} />
        <div style={{ minWidth: 0 }}>
          <h2 className="askmax__title">Price a job</h2>
          <p className="askmax__sub">Say what needs done. Then where it is, measure the rooms if you want to (LiDAR on a phone that has it), and MAX prices it from your rates.</p>
        </div>
      </div>
      <div className="askmax__row">
        <input className="askmax__input" value={text} onChange={(e) => setText(e.target.value)} placeholder="What needs done? e.g. Bathroom refit, tile floor and walls…" aria-label="What needs done" />
        <button type="submit" className="askmax__btn askmax__btn--go" aria-label="Price a job"><span>Price a job</span><ArrowRightIcon size={16} /></button>
      </div>
      <div className="askmax__chips">
        {IDEAS.map((c) => <button key={c} type="button" className="max-chip" onClick={() => start(c)}><ScanIcon size={13} /> {c}</button>)}
        <button type="button" className="max-chip" style={{ borderStyle: 'dashed' }} onClick={() => openMax({ open: true, keyboard: true })}><MicIcon size={13} /> Ask MAX something else</button>
      </div>
      {limits && <div className="askmax__limit">MAX prices jobs up to {fmtMoney0(limits.limitGbp)} ex VAT. Bigger jobs go to the AI QS team for a full take-off.</div>}
    </form>
  );
}
