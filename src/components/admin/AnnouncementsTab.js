import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../utils/api';
import { AnnouncementCard } from '../AnnouncementPopup';

// Admin → Announcements (server/announcements.js). Popups customers see on
// their dashboard, once each, on the website and in the app. A new one starts
// switched off: write it, preview it, then switch it on. Closing it — either
// button — is remembered per account, so nobody sees one twice.

const EMPTY = { title: '', body: '', highlight: '', button_label: '', button_link: '', audience: 'all', placement: 'both', min_account_days: 1, ends_at: '' };
const STATE = { live: ['Live', 'success'], off: ['Off', 'muted'], ended: ['Ended', 'muted'] };
const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '—');
const day = (iso) => (iso ? String(iso).slice(0, 10) : '');

export default function AnnouncementsTab({ t, children }) {
  const [data, setData] = useState(null);
  const [editing, setEditing] = useState(null); // { id?, ...fields }
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState(null);

  function flash(text, type) { setMsg({ text, type: type || 'success' }); setTimeout(() => setMsg(null), 6000); }
  const load = useCallback(() => {
    apiFetch('/admin/announcements').then(setData).catch((e) => flash(e.message || 'Could not load the announcements', 'error'));
  }, []);
  useEffect(() => { load(); }, [load]);

  async function save() {
    setBusy('save');
    try {
      const body = JSON.stringify(editing);
      if (editing.id) await apiFetch('/admin/announcements/' + editing.id, { method: 'PUT', body });
      else await apiFetch('/admin/announcements', { method: 'POST', body });
      flash(editing.id ? 'Saved.' : 'Saved as a draft. Preview it, then switch it on.');
      setEditing(null);
      load();
    } catch (e) { flash(e.message || 'Could not save', 'error'); }
    finally { setBusy(''); }
  }

  async function setLive(a, live) {
    if (live && !window.confirm('Switch on "' + a.title + '"?\n\nAbout ' + a.would_reach + ' customer' + (a.would_reach === 1 ? '' : 's') + ' will see it on their dashboard, once each.')) return;
    setBusy(a.id);
    try {
      await apiFetch('/admin/announcements/' + a.id + '/live', { method: 'POST', body: JSON.stringify({ live }) });
      flash(live ? 'Live. Customers see it the next time they open their dashboard.' : 'Switched off.');
      load();
    } catch (e) { flash(e.message || 'Could not change it', 'error'); }
    finally { setBusy(''); }
  }

  async function remove(a) {
    if (!window.confirm('Delete "' + a.title + '"?')) return;
    setBusy(a.id);
    try {
      await apiFetch('/admin/announcements/' + a.id, { method: 'DELETE' });
      flash('Deleted.');
      load();
    } catch (e) { flash(e.message || 'Could not delete it', 'error'); }
    finally { setBusy(''); }
  }

  const card = { background: t.card, border: '1px solid ' + t.border, borderRadius: 14, padding: 20, boxShadow: t.shadowSm };
  const h3 = { fontSize: 15, fontWeight: 600, color: t.text, margin: '0 0 6px' };
  const sub = { fontSize: 13, color: t.textMuted, margin: '0 0 12px', lineHeight: 1.5 };
  const btn = (kind) => ({
    padding: '8px 14px', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1,
    border: '1px solid ' + (kind === 'plain' ? t.border : 'transparent'),
    background: kind === 'primary' ? t.accent : kind === 'danger' ? t.dangerBg : t.surfaceHover,
    color: kind === 'primary' ? t.accentText : kind === 'danger' ? t.danger : t.text,
  });
  const chip = (tone) => ({
    display: 'inline-block', padding: '2px 8px', borderRadius: 999, fontSize: 11, fontWeight: 700, marginRight: 6,
    background: tone === 'success' ? t.successBg : t.surfaceHover, color: tone === 'success' ? t.success : t.textSecondary,
  });
  const label = { display: 'block', fontSize: 12, fontWeight: 600, color: t.textSecondary, margin: '12px 0 5px' };
  const input = { width: '100%', boxSizing: 'border-box', padding: '9px 11px', borderRadius: 8, border: '1px solid ' + t.borderInput, background: t.inputBg, color: t.text, fontSize: 14, fontFamily: 'inherit' };
  const count = (v, max) => <span style={{ float: 'right', fontWeight: 400, color: (v || '').length > max ? t.danger : t.textMuted }}>{(v || '').length}/{max}</span>;

  const limits = (data && data.limits) || { title: 90, body: 400, highlight: 24, button_label: 30, button_link: 300 };
  const set = (k, v) => setEditing((e) => ({ ...e, [k]: v }));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={card}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 260 }}>
            <h3 style={h3}>Popups</h3>
            <p style={{ ...sub, margin: 0 }}>
              Shown on the customer's dashboard, on the website and in the app, once each. It comes back at most {(data && data.max_shows) || 3} times
              if they leave without closing it. Admins never get one. A new popup starts switched off: preview it, then switch it on.
            </p>
          </div>
          {!editing && <button type="button" style={btn('primary')} onClick={() => setEditing({ ...EMPTY })}>New popup</button>}
        </div>
        {msg && <div role="status" style={{ marginTop: 12, fontSize: 13, color: msg.type === 'error' ? t.danger : t.success }}>{msg.text}</div>}
      </div>

      {editing && (
        <div style={card}>
          <h3 style={h3}>{editing.id ? 'Edit popup' : 'New popup'}</h3>
          <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'flex-start' }}>
            <div style={{ flex: '1 1 340px', minWidth: 0 }}>
              <label style={label} htmlFor="ann-title">Title {count(editing.title, limits.title)}</label>
              <input id="ann-title" style={input} value={editing.title} onChange={(e) => set('title', e.target.value)} placeholder="Get paid for every builder you send us" />
              <label style={label} htmlFor="ann-body">Message {count(editing.body, limits.body)}</label>
              <textarea id="ann-body" style={{ ...input, minHeight: 96, resize: 'vertical' }} value={editing.body} onChange={(e) => set('body', e.target.value)} />
              <label style={label} htmlFor="ann-hl">Big highlight at the top (optional) {count(editing.highlight, limits.highlight)}</label>
              <input id="ann-hl" style={input} value={editing.highlight || ''} onChange={(e) => set('highlight', e.target.value)} placeholder="Earn 20%" />
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 160px' }}>
                  <label style={label} htmlFor="ann-bl">Button text {count(editing.button_label, limits.button_label)}</label>
                  <input id="ann-bl" style={input} value={editing.button_label || ''} onChange={(e) => set('button_label', e.target.value)} placeholder="See how it works" />
                </div>
                <div style={{ flex: '1 1 160px' }}>
                  <label style={label} htmlFor="ann-link">Button opens</label>
                  <input id="ann-link" style={input} value={editing.button_link || ''} onChange={(e) => set('button_link', e.target.value)} placeholder="/affiliates or https://…" />
                </div>
              </div>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 200px' }}>
                  <label style={label} htmlFor="ann-aud">Who sees it</label>
                  <select id="ann-aud" style={input} value={editing.audience} onChange={(e) => set('audience', e.target.value)}>
                    {Object.entries((data && data.audiences) || { all: 'Every customer' }).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </div>
                <div style={{ flex: '1 1 160px' }}>
                  <label style={label} htmlFor="ann-where">Where</label>
                  <select id="ann-where" style={input} value={editing.placement} onChange={(e) => set('placement', e.target.value)}>
                    {Object.entries((data && data.placements) || { both: 'Website and app' }).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 200px' }}>
                  <label style={label} htmlFor="ann-days">Skip accounts newer than (days)</label>
                  <input id="ann-days" style={input} type="number" min="0" max="365" value={editing.min_account_days} onChange={(e) => set('min_account_days', e.target.value)} />
                </div>
                <div style={{ flex: '1 1 160px' }}>
                  <label style={label} htmlFor="ann-end">Stop showing after (optional)</label>
                  <input id="ann-end" style={input} type="date" value={day(editing.ends_at)} onChange={(e) => set('ends_at', e.target.value)} />
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, marginTop: 18 }}>
                <button type="button" style={btn('primary')} disabled={!!busy} onClick={save}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
                <button type="button" style={btn('plain')} disabled={!!busy} onClick={() => setEditing(null)}>Cancel</button>
              </div>
            </div>
            <div style={{ flex: '0 1 440px', minWidth: 0 }}>
              <div style={{ ...label, marginTop: 12 }}>How it looks</div>
              <div style={{ background: 'rgba(10,15,28,0.62)', borderRadius: 14, padding: 16, display: 'flex', justifyContent: 'center' }}>
                <AnnouncementCard a={{ ...editing, title: editing.title || 'Your title' }} onPrimary={() => {}} onClose={() => {}} titleId="ann-preview-title" />
              </div>
            </div>
          </div>
        </div>
      )}

      {data && data.announcements.length === 0 && !editing && <div style={{ ...card, color: t.textMuted, fontSize: 13 }}>No popups yet.</div>}
      {data && data.announcements.map((a) => {
        const [stateLabel, tone] = STATE[a.state] || STATE.off;
        const s = a.stats;
        return (
          <div key={a.id} style={card} data-announcement={a.id}>
            <div style={{ marginBottom: 8 }}>
              <span style={chip(tone)}>{stateLabel}</span>
              <span style={chip()}>{(data.audiences || {})[a.audience] || a.audience}</span>
              <span style={chip()}>{(data.placements || {})[a.placement] || a.placement}</span>
              {a.ends_at && <span style={chip()}>until {day(a.ends_at)}</span>}
            </div>
            <h3 style={h3}>{a.title}</h3>
            {a.highlight && <p style={{ ...sub, margin: '0 0 6px' }}>Highlight: <b style={{ color: t.text }}>{a.highlight}</b></p>}
            {a.body && <p style={{ ...sub, whiteSpace: 'pre-line' }}>{a.body}</p>}
            {a.button_label && <p style={{ ...sub, marginTop: -6 }}>Button: <b style={{ color: t.text }}>{a.button_label}</b> → {a.button_link}</p>}
            <div style={{ fontSize: 13, color: t.textSecondary, margin: '4px 0 14px', lineHeight: 1.6 }} data-testid="announcement-stats">
              Seen by <b>{s.seen}</b> · clicked <b>{s.clicked}</b> ({pct(s.clicked, s.seen)}) · closed <b>{s.dismissed}</b>{s.seen ? ' · ' + s.in_app + ' in the app' : ''}
              <br />
              {a.state === 'live'
                ? <>Still due for about <b>{a.reach}</b> customer{a.reach === 1 ? '' : 's'}.</>
                : <>Would reach about <b>{a.would_reach}</b> customer{a.would_reach === 1 ? '' : 's'} if switched on.</>}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {a.active
                ? <button type="button" style={btn('plain')} disabled={!!busy} onClick={() => setLive(a, false)}>Switch off</button>
                : <button type="button" style={btn('primary')} disabled={!!busy} onClick={() => setLive(a, true)}>Switch on</button>}
              <button type="button" style={btn('plain')} disabled={!!busy} onClick={() => setPreview(a)}>Preview</button>
              <button type="button" style={btn('plain')} disabled={!!busy} onClick={() => setEditing({ ...EMPTY, ...a, highlight: a.highlight || '', button_label: a.button_label || '', button_link: a.button_link || '', ends_at: a.ends_at || '' })}>Edit</button>
              {s.seen === 0 && <button type="button" style={btn('danger')} disabled={!!busy} onClick={() => remove(a)}>Delete</button>}
            </div>
          </div>
        );
      })}

      {children}

      {preview && (
        <div
          data-overlay="announcement-preview"
          onClick={(e) => { if (e.target === e.currentTarget) setPreview(null); }}
          style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(10,15,28,0.62)', backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
        >
          <AnnouncementCard a={preview} onPrimary={() => setPreview(null)} onClose={() => setPreview(null)} titleId="ann-preview-modal-title" />
        </div>
      )}
    </div>
  );
}
