import React from 'react';
import { Button } from '../../ui';
import { CheckCircleIcon, AlertTriangleIcon, InfoIcon, MeasureIcon, RefreshIcon, TrashIcon, ScanIcon } from '../Icons';

// ═══ After a LiDAR scan: what to look at again ══════════════════════════════
// The server's scan check (surveyGeometry.scanCheck): walls that didn't join,
// a wall the scanner wasn't sure of, an odd height, a door it missed, a floor
// reading that disagrees. A warning about one wall offers the tape for it, so
// the builder fixes that wall without unlocking the room.

export function ScanCheck({ check, hasDoor, onTape }) {
  if (!check || !Array.isArray(check.items)) return null;
  // A door added by hand since the scan answers "no door".
  const items = check.items.filter((i) => !(i.code === 'no_door' && hasDoor));
  const warns = items.filter((i) => i.level === 'warn');
  const infos = items.filter((i) => i.level === 'info');
  const ok = !warns.length;
  return (
    <div className={'scan-check' + (ok ? ' scan-check--ok' : ' scan-check--warn')} role="status">
      <div className="scan-check__head">
        {ok ? <CheckCircleIcon size={16} /> : <AlertTriangleIcon size={16} />}
        <b>{ok ? 'Scan checked: it looks right' : warns.length === 1 ? 'Scan checked: one thing to look at' : 'Scan checked: ' + warns.length + ' things to look at'}</b>
      </div>
      <ul className="scan-check__list">
        {[...warns, ...infos].map((i) => (
          <li key={i.code} className={'scan-check__item scan-check__item--' + i.level}>
            {i.level === 'warn' ? <AlertTriangleIcon size={13} /> : <InfoIcon size={13} />}
            <span>{i.text}</span>
            {i.wall && i.level === 'warn' && onTape && <button type="button" className="scan-check__tape" onClick={() => onTape(i.wall)}><MeasureIcon size={12} /> Tape wall {i.wall}</button>}
          </li>
        ))}
        {ok && !infos.length && items.some((i) => i.code === 'closed') && <li className="scan-check__item scan-check__item--ok"><CheckCircleIcon size={13} /><span>The walls joined all the way round and a door was found.</span></li>}
      </ul>
    </div>
  );
}

// A scan kept on the phone because there was no signal to send it.
export function PendingScanBanner({ entries, busy, onRetry, onDiscard }) {
  if (!entries || !entries.length) return null;
  const e = entries[0];
  const when = new Date(e.created_at);
  const at = isNaN(when) ? '' : when.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const photos = entries.reduce((n, x) => n + ((x.photos || []).length), 0);
  return (
    <div className="scan-wait" role="status">
      <span className="scan-wait__ic"><ScanIcon size={18} /></span>
      <div className="scan-wait__text">
        <b>{entries.length > 1 ? entries.length + ' scans are' : 'Your scan is'} saved on this phone{at ? ' (taken ' + at + ')' : ''}</b>
        <span>No signal to send {entries.length > 1 ? 'them' : 'it'} yet{photos ? ', with ' + photos + ' photo' + (photos === 1 ? '' : 's') : ''}. {entries.length > 1 ? 'They go' : 'It goes'} up by itself when you're back online, or tap Try now.{e.error && e.tries ? ' Last try: ' + e.error : ''}</span>
      </div>
      <div className="scan-wait__actions">
        <Button size="sm" onClick={onRetry} disabled={busy}><RefreshIcon size={13} color="currentColor" /> {busy ? 'Sending…' : 'Try now'}</Button>
        {onDiscard && <Button size="sm" variant="ghost" onClick={() => onDiscard(e.id)} disabled={busy} aria-label="Delete the saved scan"><TrashIcon size={13} color="currentColor" /></Button>}
      </div>
    </div>
  );
}

// What the scanner saw in the room, measured: what MAX prices fittings from.
export function FittingsSeen({ fittings }) {
  if (!fittings || !Array.isArray(fittings.lines) || !fittings.lines.length) return null;
  return (
    <div className="scan-fit">
      <div className="scan-fit__head"><ScanIcon size={14} /> Seen by the scanner, measured</div>
      <ul>{fittings.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
      <div className="scan-fit__foot">MAX prices kitchen, bathroom, fireplace and stair work from these sizes. Fittings the scanner can't see (sockets, radiators) go in the list below.</div>
    </div>
  );
}
