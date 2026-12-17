import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../utils/api';

// Admin → Announcements → Push notifications (server/promoPush.js). One
// notification to the phones of everyone who said yes to news and offers in
// the app, and nobody else (Apple 4.5.4). Test it on your own phone first.

const DRAFT = {
  title: 'Earn 20% with AI QS',
  body: 'Know other builders? Send them our way and earn 20% of what they pay for a year. Tap to see how.',
  path: '/affiliates',
};
const when = (raw) => {
  if (!raw) return '';
  const d = new Date(String(raw).replace(' ', 'T') + (/[zZ]$/.test(String(raw)) ? '' : 'Z'));
  return isNaN(d) ? '' : d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

export default function PromoPushPanel({ t }) {
  const [data, setData] = useState(null);
  const [form, setForm] = useState(DRAFT);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState(null);

  const load = useCallback(() => {
    apiFetch('/admin/push/promo').then(setData).catch((e) => setMsg({ text: e.message || 'Could not load', type: 'error' }));
  }, []);
  useEffect(() => { load(); }, [load]);
  // While a send is going out, watch it finish.
  const sending = data && data.sends.some((s) => s.status === 'sending');
  useEffect(() => {
    if (!sending) return undefined;
    const id = setInterval(load, 3000);
    return () => clearInterval(id);
  }, [sending, load]);

  async function test() {
    setBusy('test'); setMsg(null);
    try {
      const r = await apiFetch('/admin/push/promo/test', { method: 'POST', body: JSON.stringify(form) });
      setMsg({ text: r.message, type: r.ok ? 'success' : 'error' });
    } catch (e) { setMsg({ text: e.message || 'Could not send the test', type: 'error' }); }
    finally { setBusy(''); }
  }

  async function send() {
    const a = data.audience;
    if (!window.confirm('Send "' + form.title + '" to ' + a.devices + ' phone' + (a.devices === 1 ? '' : 's') + ' (' + a.accounts + ' customer' + (a.accounts === 1 ? '' : 's') + ' who said yes)?\n\nThis cannot be taken back.')) return;
    setBusy('send'); setMsg(null);
    try {
      const r = await apiFetch('/admin/push/promo/send', { method: 'POST', body: JSON.stringify({ ...form, expected: a.accounts }) });
      setMsg({ text: 'Going out to ' + r.accounts + ' customer' + (r.accounts === 1 ? '' : 's') + '.', type: 'success' });
    } catch (e) { setMsg({ text: e.message || 'Could not send', type: 'error' }); }
    finally { setBusy(''); load(); }
  }

  const card = { background: t.card, border: '1px solid ' + t.border, borderRadius: 14, padding: 20, boxShadow: t.shadowSm };
  const label = { display: 'block', fontSize: 12, fontWeight: 600, color: t.textSecondary, margin: '12px 0 5px' };
  const input = { width: '100%', boxSizing: 'border-box', padding: '9px 11px', borderRadius: 8, border: '1px solid ' + t.borderInput, background: t.inputBg, color: t.text, fontSize: 14, fontFamily: 'inherit' };
  const btn = (kind) => ({
    padding: '8px 14px', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1,
    border: '1px solid ' + (kind === 'plain' ? t.border : 'transparent'),
    background: kind === 'primary' ? t.accent : t.surfaceHover, color: kind === 'primary' ? t.accentText : t.text,
  });
  const limits = (data && data.limits) || { title: 60, body: 180 };
  const count = (v, max) => <span style={{ float: 'right', fontWeight: 400, color: v.length > max ? t.danger : t.textMuted }}>{v.length}/{max}</span>;
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  if (!data) return <div style={{ ...card, color: t.textMuted, fontSize: 13 }}>Loading push notifications…</div>;
  const a = data.audience;
  const setupLine = [data.setup.iphone ? null : 'iPhone', data.setup.android ? null : 'Android'].filter(Boolean);

  return (
    <div style={card} data-testid="promo-push-panel">
      <h3 style={{ fontSize: 15, fontWeight: 600, color: t.text, margin: '0 0 6px' }}>Push notifications (app)</h3>
      <p style={{ fontSize: 13, color: t.textMuted, margin: '0 0 12px', lineHeight: 1.55 }}>
        Goes only to customers who said yes to news and offers in the app. Apple allows nothing else, and job alerts are separate.
        The app asks once on the dashboard, and the menu has an on/off switch.
      </p>
      <div style={{ fontSize: 13.5, color: t.text, lineHeight: 1.7, marginBottom: 6 }} data-testid="promo-push-audience">
        <b>{a.accounts}</b> customer{a.accounts === 1 ? '' : 's'} on <b>{a.devices}</b> phone{a.devices === 1 ? '' : 's'} ({a.iphone} iPhone, {a.android} Android) would get it.
        <span style={{ color: t.textMuted }}> Said yes {a.said_yes} · said no {a.said_no} · app users not asked yet {a.not_asked}.</span>
      </div>
      {setupLine.length > 0 && (
        <div style={{ fontSize: 12.5, color: t.danger, marginBottom: 6 }}>Push is not set up on the server for {setupLine.join(' or ')} phones yet, so those would not get it.</div>
      )}

      <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div style={{ flex: '1 1 320px', minWidth: 0 }}>
          <label style={label} htmlFor="pp-title">Title {count(form.title, limits.title)}</label>
          <input id="pp-title" style={input} value={form.title} onChange={(e) => set('title', e.target.value)} />
          <label style={label} htmlFor="pp-body">Message {count(form.body, limits.body)}</label>
          <textarea id="pp-body" style={{ ...input, minHeight: 80, resize: 'vertical' }} value={form.body} onChange={(e) => set('body', e.target.value)} />
          <label style={label} htmlFor="pp-path">A tap opens</label>
          <input id="pp-path" style={input} value={form.path} onChange={(e) => set('path', e.target.value)} placeholder="/affiliates" />
          <div style={{ display: 'flex', gap: 8, marginTop: 16, flexWrap: 'wrap' }}>
            <button type="button" style={btn('plain')} disabled={!!busy} onClick={test}>{busy === 'test' ? 'Sending…' : 'Send test to my phone'}</button>
            <button type="button" style={btn('primary')} disabled={!!busy || !a.devices || sending} onClick={send}>
              {busy === 'send' ? 'Sending…' : 'Send to ' + a.devices + ' phone' + (a.devices === 1 ? '' : 's')}
            </button>
          </div>
          {msg && <div role="status" style={{ marginTop: 10, fontSize: 13, color: msg.type === 'error' ? t.danger : t.success }}>{msg.text}</div>}
        </div>
        <div style={{ flex: '0 1 340px', minWidth: 0 }}>
          <div style={{ ...label, marginTop: 12 }}>On the lock screen</div>
          <div style={{ background: 'linear-gradient(160deg, #1E293B, #0F172A)', borderRadius: 18, padding: 16 }}>
            <div style={{ background: 'rgba(255,255,255,0.88)', borderRadius: 14, padding: '10px 12px', display: 'flex', gap: 10, alignItems: 'flex-start' }}>
              <div style={{ width: 34, height: 34, borderRadius: 8, background: '#0A0F1C', color: '#F59E0B', fontWeight: 800, fontSize: 11, display: 'flex', alignItems: 'center', justifyContent: 'center', flex: '0 0 auto' }}>AI QS</div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#475569' }}><span>AI QS</span><span>now</span></div>
                <div style={{ fontSize: 14, fontWeight: 700, color: '#0F172A', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{form.title || 'Title'}</div>
                <div style={{ fontSize: 13.5, color: '#1E293B', lineHeight: 1.35, display: '-webkit-box', WebkitLineClamp: 4, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{form.body || 'Message'}</div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {data.sends.length > 0 && (
        <div style={{ marginTop: 20 }}>
          <div style={{ ...label, marginTop: 0 }}>Sent so far</div>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, color: t.text }}>
            <thead><tr style={{ color: t.textMuted, textAlign: 'left' }}><th style={{ padding: '6px 4px' }}>When</th><th style={{ padding: '6px 4px' }}>Title</th><th style={{ padding: '6px 4px' }}>Reached</th></tr></thead>
            <tbody>
              {data.sends.map((s) => (
                <tr key={s.id} style={{ borderTop: '1px solid ' + t.border }}>
                  <td style={{ padding: '6px 4px', whiteSpace: 'nowrap' }}>{when(s.created_at)}</td>
                  <td style={{ padding: '6px 4px' }}>{s.title}</td>
                  <td style={{ padding: '6px 4px' }}>
                    {s.status === 'sending' ? 'Sending… ' : ''}{s.sent} of {s.devices} phone{s.devices === 1 ? '' : 's'}
                    {s.failed ? ', ' + s.failed + ' failed' : ''}{s.status === 'failed' ? ' (stopped)' : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
