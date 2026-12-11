// Scans waiting to go up. A LiDAR scan is ten minutes of walking a room; on
// site the signal is often one bar or none, and an upload that fails must not
// throw that away. So a finished scan is written to the phone first (with the
// photos taken during it, which the scanner saved as files) and only then
// sent. If it can't be sent now it stays here, and goes up by itself when the
// app comes back to the front, when the phone is back online, or when the
// builder taps "Try now" — rooms of a whole floor are created as they go.
//
// An entry: { id, surveyId, roomId (null until a floor-scan room exists),
//   name, room_type, floor_level, group, capture (null once sent),
//   photos: [file paths still to send], created_at, tries, error }
// Kept in localStorage: a capture is a few tens of KB, a floor a few hundred.
import { apiFetch, apiUpload } from '../utils/api';
import compressImage from '../utils/compressImage';
import { photoFile, discardFiles } from './roomScan';

const KEY = 'aiqs_pending_scans';
const EVENT = 'aiqs:pending-scans';
let memory = null;   // used when the phone's storage is unavailable or full

function read() {
  try {
    const raw = localStorage.getItem(KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch (e) { return memory || []; }
}
function write(list) {
  memory = list;
  try {
    if (list.length) localStorage.setItem(KEY, JSON.stringify(list)); else localStorage.removeItem(KEY);
    return true;
  } catch (e) { return false; }
}
function announce(detail) {
  try { window.dispatchEvent(new CustomEvent(EVENT, { detail: detail || {} })); } catch (e) { /* no window */ }
}
function patch(id, change) {
  const list = read();
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) return null;
  list[i] = { ...list[i], ...change };
  write(list);
  return list[i];
}
function drop(id) { write(read().filter((x) => x.id !== id)); }

// The scans still waiting, optionally only one job's or one room's.
export function pendingScans(filter) {
  const f = filter || {};
  return read().filter((x) => (!f.surveyId || x.surveyId === f.surveyId) && (!f.roomId || x.roomId === f.roomId));
}

// Keep a scan on the phone. Returns the entry, with `onPhone: false` when the
// phone wouldn't store it (it is then only held until the app closes).
export function addPendingScan(scan) {
  const entry = {
    id: 'scan-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    surveyId: scan.surveyId, roomId: scan.roomId || null,
    name: scan.name || '', room_type: scan.room_type || '', floor_level: scan.floor_level || '', group: scan.group || null,
    capture: scan.capture || null, photos: Array.isArray(scan.photos) ? scan.photos.slice(0, 24) : [],
    created_at: new Date().toISOString(), tries: 0, error: '',
  };
  const onPhone = write([...read(), entry]);
  announce({ added: entry.id });
  return { ...entry, onPhone };
}

// Give up on a waiting scan (the builder chose to), deleting its photos.
export async function discardPendingScan(id) {
  const entry = read().find((x) => x.id === id);
  drop(id);
  if (entry) await discardFiles(entry.photos);
  announce({ discarded: id });
}

export function onPendingScans(fn) {
  const h = (e) => fn(e.detail || {});
  window.addEventListener(EVENT, h);
  return () => window.removeEventListener(EVENT, h);
}

// No signal, the server restarting, or the session needing a sign-in: try
// again later. Anything else (the room was deleted, the scan can't be read)
// won't get better by trying again.
const worthRetrying = (e) => !e || !e.status || e.status >= 500 || [401, 403, 408, 425, 429].includes(e.status);

async function sendOne(start) {
  let e = start;
  let room = null;
  if (!e.roomId) {
    const r = await apiFetch('/surveys/' + e.surveyId + '/rooms', { method: 'POST', retries: 1, body: JSON.stringify({ name: e.name || undefined, room_type: e.room_type || undefined, floor_level: e.floor_level || undefined }) });
    e = patch(e.id, { roomId: r.room.id }) || { ...e, roomId: r.room.id };
    announce({ roomCreated: e.roomId, surveyId: e.surveyId });
  }
  if (e.capture) {
    const r = await apiFetch('/surveys/rooms/' + e.roomId + '/roomplan', { method: 'POST', retries: 1, body: JSON.stringify({ json: e.capture, ...(e.group ? { scan_group: e.group } : {}) }) });
    room = r.room;
    e = patch(e.id, { capture: null }) || { ...e, capture: null };
  }
  while (e.photos && e.photos.length) {
    const chunk = e.photos.slice(0, 10);
    const fd = new FormData();
    let added = 0;
    for (let i = 0; i < chunk.length; i++) {
      try {
        const file = await photoFile(chunk[i], i);
        fd.append('photos', await compressImage(file, 2000, 0.86), file.name);
        added++;
      } catch (err) { if (!(err && err.gone)) throw err; }
    }
    let full = false;
    if (added) {
      fd.append('kind', 'general');
      fd.append('caption', 'Taken during the LiDAR scan');
      try {
        const r = await apiUpload('/surveys/rooms/' + e.roomId + '/photos', fd);
        room = room ? { ...room, photos: r.photos, photo_count: r.photos.length } : room;
      } catch (err) {
        // The room already holds as many photos as it can: keep the scan,
        // let the rest of the photos go.
        if (err && err.status === 400) full = true; else throw err;
      }
    }
    const rest = full ? [] : e.photos.slice(chunk.length);
    await discardFiles(full ? e.photos : chunk);
    e = patch(e.id, { photos: rest }) || { ...e, photos: rest };
  }
  drop(e.id);
  return { roomId: e.roomId, surveyId: e.surveyId, room };
}

// Send what is waiting, one scan at a time. Resolves to
// { sent: [{ roomId, surveyId, room }], waiting, failed: [{ id, error }] }.
// Only one run at a time: a second call shares the first.
let running = null;
export function flushPendingScans(opts) {
  if (running) return running;
  const only = (opts && opts.id) || null;
  running = (async () => {
    const sent = []; const failed = [];
    for (const entry of read().filter((x) => !only || x.id === only)) {
      try {
        const done = await sendOne(entry);
        sent.push(done);
        announce({ sent: entry.id, roomId: done.roomId, surveyId: done.surveyId });
      } catch (err) {
        const message = (err && err.message) || 'Could not send the scan.';
        if (worthRetrying(err)) {
          patch(entry.id, { tries: (entry.tries || 0) + 1, error: message });
          // No signal for one is no signal for the rest: stop for now.
          if (!err || !err.status) break;
        } else {
          const gone = read().find((x) => x.id === entry.id);
          drop(entry.id);
          if (gone) await discardFiles(gone.photos);
          failed.push({ id: entry.id, roomId: entry.roomId, error: message });
          announce({ failed: entry.id, roomId: entry.roomId, error: message });
        }
      }
    }
    return { sent, failed, waiting: read().length };
  })().finally(() => { running = null; announce({ flushed: true }); });
  return running;
}
