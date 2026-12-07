import React, { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '../../utils/api';

// Admin → Storage: what is on the Render disk (server/diskUsage.js), and the
// two clean-ups. Leftover temporary folders also go by themselves every few
// hours; the server's copies of submitted drawings only go on a click here.

function size(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1e9) return (n / 1e9).toFixed(2) + ' GB';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + ' MB';
  if (n >= 1e3) return Math.round(n / 1e3) + ' KB';
  return n + ' bytes';
}
const sets = (n) => n + ' drawing set' + (n === 1 ? '' : 's');

export default function StorageTab({ t }) {
  const [data, setData] = useState(null);
  const [days, setDays] = useState(30);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState(null);

  function flash(text, type) { setMsg({ text, type: type || 'success' }); setTimeout(() => setMsg(null), 6000); }
  const load = useCallback((keep) => {
    setBusy((b) => b || 'load');
    apiFetch('/admin/storage?keep_days=' + keep)
      .then((d) => setData(d))
      .catch((e) => flash(e.message || 'Could not measure the disk', 'error'))
      .finally(() => setBusy((b) => (b === 'load' ? '' : b)));
  }, []);
  useEffect(() => { load(days); }, [load, days]);

  async function sweep() {
    setBusy('sweep');
    try {
      const r = await apiFetch('/admin/storage/sweep-temp', { method: 'POST' });
      flash(r.count ? 'Removed ' + r.count + ' leftover folder' + (r.count === 1 ? '' : 's') + ', freeing ' + size(r.bytes) + '.' : 'Nothing to remove.');
      load(days);
    } catch (e) { flash(e.message || 'Could not clear the temporary files', 'error'); }
    finally { setBusy(''); }
  }

  async function prune() {
    const d = data && data.submissions && data.submissions.deletable;
    if (!d || !d.count) return;
    if (!window.confirm('Delete the server\'s copy of ' + sets(d.count) + ' (' + size(d.bytes) + ')?\n\nThese were forwarded to Google Drive more than ' + days + ' days ago. The files in Google Drive are not touched, and nothing a customer sees in the portal changes.\n\nThis cannot be undone.')) return;
    setBusy('prune');
    try {
      const r = await apiFetch('/admin/storage/prune-submissions', { method: 'POST', body: JSON.stringify({ older_than_days: days }) });
      flash('Deleted the server copies of ' + sets(r.count) + ', freeing ' + size(r.bytes) + '.');
      load(days);
    } catch (e) { flash(e.message || 'Could not delete the copies', 'error'); }
    finally { setBusy(''); }
  }

  const card = { background: t.card, border: '1px solid ' + t.border, borderRadius: 14, padding: 20, boxShadow: t.shadowSm };
  const h3 = { fontSize: 15, fontWeight: 600, color: t.text, margin: '0 0 6px' };
  const sub = { fontSize: 13, color: t.textMuted, margin: '0 0 14px', lineHeight: 1.5 };
  const btn = (kind) => ({
    padding: '9px 16px', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1,
    border: '1px solid ' + (kind === 'plain' ? t.border : 'transparent'),
    background: kind === 'danger' ? (t.danger || '#DC2626') : kind === 'primary' ? t.accent : t.surfaceHover,
    color: kind === 'danger' ? '#fff' : kind === 'primary' ? t.accentText : t.text,
  });
  const row = { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, padding: '10px 0', borderTop: '1px solid ' + t.border, fontSize: 13 };

  if (!data) return <div style={{ color: t.textMuted, fontSize: 13 }}>{busy === 'load' ? 'Measuring the disk… (this can take a minute on a full disk)' : 'No storage figures yet.'}</div>;

  const disk = data.disk;
  const used = disk ? disk.total - disk.free : data.used;
  const pct = disk && disk.total ? Math.min(100, Math.round((used / disk.total) * 100)) : null;
  const s = data.submissions;
  const barColor = pct >= 90 ? (t.danger || '#DC2626') : pct >= 75 ? (t.warning || '#D97706') : t.accent;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {msg && <div style={{ padding: '10px 14px', borderRadius: 10, fontSize: 13, background: msg.type === 'error' ? 'var(--danger-bg)' : 'var(--success-bg, ' + t.surface + ')', color: msg.type === 'error' ? (t.danger || '#DC2626') : t.text, border: '1px solid ' + t.border }}>{msg.text}</div>}

      <div style={card}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h3 style={h3}>Render disk</h3>
            <p style={{ ...sub, margin: 0 }}>
              {disk ? <><strong style={{ color: t.text }}>{size(used)}</strong> used of {size(disk.total)} · {size(disk.free)} free</> : <><strong style={{ color: t.text }}>{size(data.used)}</strong> used</>}
            </p>
          </div>
          <button type="button" style={btn('plain')} disabled={!!busy} onClick={() => load(days)}>{busy === 'load' ? 'Measuring…' : 'Measure again'}</button>
        </div>
        {pct != null && (
          <div style={{ marginTop: 12, height: 10, borderRadius: 999, background: t.surfaceHover, overflow: 'hidden' }}>
            <div style={{ width: pct + '%', height: '100%', background: barColor }} />
          </div>
        )}
        <p style={{ ...sub, margin: '8px 0 0', fontSize: 12 }}>Measured {new Date(data.measured_at).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</p>
      </div>

      <div style={card}>
        <h3 style={h3}>What is using it</h3>
        <p style={sub}>Largest first.</p>
        {data.folders.map((f) => (
          <div key={f.name} style={row}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontFamily: 'var(--font-mono)', color: t.text, fontWeight: 600 }}>{f.name}</div>
              {f.about && <div style={{ color: t.textMuted, fontSize: 12, marginTop: 2 }}>{f.about}</div>}
            </div>
            <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
              <div style={{ color: t.text, fontWeight: 600 }}>{size(f.bytes)}</div>
              <div style={{ color: t.textMuted, fontSize: 12 }}>{f.files.toLocaleString('en-GB')} file{f.files === 1 ? '' : 's'}</div>
            </div>
          </div>
        ))}
      </div>

      <div style={card}>
        <h3 style={h3}>Drawings customers sent</h3>
        <p style={sub}>
          The server keeps its own copy of every drawing set sent with Submit Drawings, in case forwarding to Google Drive fails.
          Once a set has reached Drive the copy is not used again, but it is never deleted by itself.
        </p>
        <div style={row}>
          <div>
            <div style={{ color: t.text, fontWeight: 600 }}>
              Reached Google Drive more than{' '}
              <select value={days} onChange={(e) => setDays(Number(e.target.value))} disabled={!!busy} style={{ font: 'inherit', padding: '2px 6px', borderRadius: 6, border: '1px solid ' + t.border, background: t.surface, color: t.text }}>
                {[14, 30, 60, 90, 180, 365].map((d) => <option key={d} value={d}>{d}</option>)}
              </select>{' '}days ago
            </div>
            <div style={{ color: t.textMuted, fontSize: 12, marginTop: 2 }}>Safe to delete: the files stay in Google Drive.</div>
          </div>
          <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
            <div style={{ color: t.text, fontWeight: 600 }}>{size(s.deletable.bytes)}</div>
            <div style={{ color: t.textMuted, fontSize: 12 }}>{sets(s.deletable.count)}</div>
          </div>
        </div>
        <div style={row}>
          <div style={{ color: t.textSecondary }}>Reached Google Drive in the last {days} days <span style={{ color: t.textMuted }}>· kept</span></div>
          <div style={{ textAlign: 'right', whiteSpace: 'nowrap', color: t.textSecondary }}>{size(s.recent.bytes)} · {sets(s.recent.count)}</div>
        </div>
        <div style={row}>
          <div style={{ color: t.textSecondary }}>Not forwarded (failed or still sending) <span style={{ color: t.textMuted }}>· kept, this is the only copy</span></div>
          <div style={{ textAlign: 'right', whiteSpace: 'nowrap', color: t.textSecondary }}>{size(s.kept.bytes)} · {sets(s.kept.count)}</div>
        </div>
        {s.unmatched.count > 0 && (
          <div style={row}>
            <div style={{ color: t.textSecondary }}>No matching submission in the inbox <span style={{ color: t.textMuted }}>· kept</span></div>
            <div style={{ textAlign: 'right', whiteSpace: 'nowrap', color: t.textSecondary }}>{size(s.unmatched.bytes)} · {sets(s.unmatched.count)}</div>
          </div>
        )}
        <div style={{ marginTop: 14 }}>
          <button type="button" style={btn(s.deletable.count ? 'danger' : 'plain')} disabled={!!busy || !s.deletable.count} onClick={prune}>
            {busy === 'prune' ? 'Deleting…' : s.deletable.count ? 'Delete ' + sets(s.deletable.count) + ' (' + size(s.deletable.bytes) + ')' : 'Nothing to delete'}
          </button>
        </div>
      </div>

      <div style={card}>
        <h3 style={h3}>Leftover temporary files</h3>
        <p style={sub}>
          Working folders from reading drawings that a restart or deploy interrupted. They are removed automatically every 6 hours
          once they are 12 hours old.
        </p>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ fontSize: 13, color: t.text }}><strong>{size(data.temp.bytes)}</strong> <span style={{ color: t.textMuted }}>in {data.temp.count} folder{data.temp.count === 1 ? '' : 's'}</span></div>
          <button type="button" style={btn('plain')} disabled={!!busy || !data.temp.count} onClick={sweep}>{busy === 'sweep' ? 'Clearing…' : 'Clear now'}</button>
        </div>
      </div>
    </div>
  );
}
