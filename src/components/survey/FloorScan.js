import React, { useState } from 'react';
import { Button, Modal, Field, useToast } from '../../ui';
import { ScanIcon, CheckIcon } from '../Icons';
import { scanFloor } from '../../native/roomScan';
import { addPendingScan, flushPendingScans, pendingScans } from '../../native/pendingScans';
import { FLOOR_LEVELS } from '../../utils/surveyGeometry';

// ═══ Scan a whole floor in one go ═══════════════════════════════════════════
// iOS 17 builds of the app (lidarStatus().floor): the builder walks room after
// room without stopping. After each one they tap Done, name it, walk into the
// next and tap "Scan the next room"; Finish when the floor is done. Every room
// is scanned in the same AR session, so they share a frame and the server
// lays them out on one plan. Each room is kept on the phone first and sent
// from there (pendingScans.js), so a floor scanned with no signal is not lost:
// the rooms are created and filled in when the signal comes back.

const TYPE_OF = { kitchen: 'Kitchen', bathroom: 'Bathroom', bedroom: 'Bedroom', livingRoom: 'Living room', dining: 'Dining room' };

export default function FloorScanModal({ surveyId, taken = [], onClose, onDone }) {
  const toast = useToast();
  const [floor, setFloor] = useState('Ground');
  const [phase, setPhase] = useState('intro');    // intro | saving

  const start = async () => {
    let rooms;
    try { rooms = await scanFloor(); }
    catch (e) { toast.error(e && e.message ? e.message : 'The scanner did not finish.'); return; }
    if (!rooms || !rooms.length) { onClose(); return; }
    // One group for the floor: rooms in it are drawn together.
    const group = 'floor-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const used = new Set(taken);
    const nameFor = (r, i) => {
      let n = (r.name || '').trim() || TYPE_OF[r.type] || 'Room ' + (taken.length + i + 1);
      if (used.has(n)) { let k = 2; while (used.has(n + ' ' + k)) k += 1; n = n + ' ' + k; }
      used.add(n);
      return n;
    };
    const ids = rooms.map((r, i) => addPendingScan({ surveyId, name: nameFor(r, i), room_type: TYPE_OF[r.type] || '', floor_level: floor, group, capture: r.capture, photos: r.photos }).id);
    setPhase('saving');
    try {
      let sent = 0;
      // Usually one pass; a send already running when this started (the app
      // coming back to the front) may not have had these in it.
      for (let pass = 0; pass < 2; pass++) {
        const r = await flushPendingScans();
        sent += r.sent.filter((x) => x.surveyId === surveyId).length;
        if (!pendingScans({ surveyId }).some((x) => ids.includes(x.id))) break;
        if (!r.sent.length) break;
      }
      const left = pendingScans({ surveyId }).filter((x) => ids.includes(x.id)).length;
      if (!left) toast.success(rooms.length + ' rooms saved and laid out on one plan.');
      else if (sent) toast.show(sent + ' rooms saved. ' + left + ' more ' + (left === 1 ? 'is' : 'are') + ' kept on this phone and go up when you\'re back online.');
      else toast.show('No signal just now. The ' + rooms.length + ' rooms are saved on this phone and go up by themselves when you\'re back online.');
    } catch (e) { toast.error(e.message || 'Could not save the rooms.'); }
    onDone && onDone();
  };

  if (phase === 'saving') {
    return <div className="sr-busy" role="status" aria-live="polite"><div className="sr-busy__card"><div className="sr-busy__ring" /><div className="sr-busy__title">Saving the floor</div><div className="sr-busy__sub">Each room, its walls, doors and windows, and the photos you took.</div></div></div>;
  }
  return (
    <Modal title="Scan the whole floor" onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={start}><ScanIcon size={14} color="currentColor" /> Start scanning</Button></>}>
      <ol className="fs-steps">
        <li><CheckIcon size={13} /> <span>Start in the first room. Walk round it slowly, then tap <b>Done</b>.</span></li>
        <li><CheckIcon size={13} /> <span>Name the room, walk into the next one and tap <b>Scan the next room</b>. Keep the phone up as you go through the door.</span></li>
        <li><CheckIcon size={13} /> <span>When every room on the floor is done, tap <b>Finish</b>. The rooms land where they really are, on one plan.</span></li>
      </ol>
      <Field label="Which floor?"><select className="ui-select" value={floor} onChange={(e) => setFloor(e.target.value)}>{FLOOR_LEVELS.map((f) => <option key={f}>{f}</option>)}</select></Field>
      <p className="fs-note">Use the shutter on the scanner to take photos as you go: they are saved with the room you are in. No signal? Every room is kept on the phone and goes up when you're back online.</p>
    </Modal>
  );
}
