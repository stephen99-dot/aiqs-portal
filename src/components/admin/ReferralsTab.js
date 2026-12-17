import React, { useEffect, useState } from 'react';
import { apiFetch } from '../../utils/api';
import { money } from '../../utils/referral';

// ═══ Admin → Referrals ═══════════════════════════════════════════════════════
// Affiliate applications, rewards and referrals waiting for a decision,
// affiliates (balances, commission %, Pay), every referral, payouts and the
// programme's numbers.

function when(iso) {
  if (!iso) return '';
  const d = new Date(String(iso).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? '' : 'Z'));
  return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: '2-digit' });
}

export default function ReferralsTab({ t }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');
  const [settings, setSettings] = useState({});
  const [attach, setAttach] = useState({ email: '', code: '' });

  function load() {
    apiFetch('/referrals/admin').then((d) => {
      setData(d);
      setSettings(Object.fromEntries(d.settings.map((s) => [s.key, s.value])));
    }).catch((e) => setError(e.message));
  }
  useEffect(load, []);

  async function act(key, path, body, method = 'POST') {
    setBusy(key); setMsg(''); setError('');
    try {
      const r = await apiFetch(path, { method, body: JSON.stringify(body || {}) });
      setMsg(r.amount_pence ? (key.startsWith('tt') ? 'Sent ' + money(r.amount_pence) + ' of test money' : 'Paid ' + money(r.amount_pence)) + ' (' + r.transfer_id + ')' : 'Done.');
      load();
    } catch (e) { setError(e.message); }
    finally { setBusy(''); }
  }

  const card = { background: t.card, border: '1px solid ' + t.border, borderRadius: 12, padding: 18, marginBottom: 18 };
  const h = { fontSize: 15, fontWeight: 700, color: t.text, margin: '0 0 12px' };
  const th = { textAlign: 'left', padding: '8px 10px', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em', color: t.textMuted, borderBottom: '1px solid ' + t.border, whiteSpace: 'nowrap' };
  const td = { padding: '8px 10px', fontSize: 13, color: t.text, borderBottom: '1px solid ' + t.border, verticalAlign: 'top' };
  const btn = (tone) => ({ padding: '6px 11px', borderRadius: 8, border: '1px solid ' + (tone === 'go' ? '#16a34a' : tone === 'stop' ? '#dc2626' : t.border), background: tone === 'go' ? '#16a34a' : 'transparent', color: tone === 'go' ? '#fff' : tone === 'stop' ? '#dc2626' : t.text, fontSize: 12, fontWeight: 600, cursor: 'pointer', marginRight: 6, marginBottom: 4 });
  const input = { padding: '7px 9px', borderRadius: 8, border: '1px solid ' + t.border, background: t.surface, color: t.text, fontSize: 13 };

  if (!data) return <div style={card}>{error || 'Loading…'}</div>;
  const pending = data.affiliates.filter((a) => a.status === 'pending');
  const others = data.affiliates.filter((a) => a.status !== 'pending');
  const T = data.totals;

  return (
    <div>
      {(msg || error) && <div style={{ ...card, borderColor: error ? '#dc2626' : '#16a34a', color: error ? '#dc2626' : t.text }}>{error || msg}</div>}
      {data.payouts_blocked && <div style={{ ...card, borderColor: '#F59E0B' }}>Affiliate payouts are off: {data.payouts_blocked}</div>}
      {!data.payouts_blocked && data.connect && data.connect.mode === 'test' && (
        <div style={{ ...card, borderColor: '#3B82F6' }} data-testid="connect-test-mode">
          <strong>Stripe Connect is in test mode</strong>{data.connect.separate_key ? ' (on STRIPE_CONNECT_SECRET_KEY)' : ''}. No real money moves, and real commission can't be paid.{' '}
          {data.connect.testers.includes('*') ? 'Every approved affiliate can connect.'
            : data.connect.testers.length ? 'Only these accounts can connect: ' + data.connect.testers.join(', ') + '.'
            : 'No one can connect yet: add emails to REFERRAL_CONNECT_TESTERS on Render.'}
          {' '}Use "Test £1" to send test money to a connected account.
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12, marginBottom: 18 }}>
        {[['Link opens', T.visits], ['Referrals', T.referrals], ['Paying', T.paying], ['Free jobs landed', T.jobs_granted], ['Free jobs held', T.jobs_held], ['Commission payable', money(T.cash_payable_pence)], ['Commission paid', money(T.cash_paid_pence)]].map(([l, v]) => (
          <div key={l} style={{ ...card, marginBottom: 0 }}><div style={{ fontSize: 22, fontWeight: 800, color: t.text }}>{v}</div><div style={{ fontSize: 12, color: t.textMuted }}>{l}</div></div>
        ))}
      </div>

      <div style={card}>
        <h3 style={h}>Affiliate applications ({pending.length})</h3>
        {pending.length === 0 ? <div style={{ color: t.textMuted, fontSize: 13 }}>None waiting.</div> : pending.map((a) => (
          <div key={a.user_id} style={{ borderTop: '1px solid ' + t.border, padding: '12px 0' }}>
            <div style={{ fontWeight: 700, color: t.text }}>{a.user.name} <span style={{ color: t.textMuted, fontWeight: 400 }}>· {a.user.email}{a.user.company ? ' · ' + a.user.company : ''} · applied {when(a.applied_at)}</span></div>
            <div style={{ fontSize: 13, color: t.text, margin: '6px 0' }}><strong>Website:</strong> {a.website || '—'}<br /><strong>Audience:</strong> {a.audience || '—'}<br /><strong>How:</strong> {a.how_promote || '—'}</div>
            <button style={btn('go')} disabled={!!busy} onClick={() => act('ap' + a.user_id, '/referrals/admin/affiliates/' + a.user_id, { decision: 'approve' })}>Approve</button>
            <button style={btn('stop')} disabled={!!busy} onClick={() => { const note = window.prompt('Reason to include in the email (optional)') ; if (note !== null) act('rj' + a.user_id, '/referrals/admin/affiliates/' + a.user_id, { decision: 'reject', note }); }}>Reject</button>
          </div>
        ))}
      </div>

      <div style={card}>
        <h3 style={h}>To check ({data.queue.length + data.flagged.length})</h3>
        {data.flagged.length === 0 && data.queue.length === 0 && <div style={{ color: t.textMuted, fontSize: 13 }}>Nothing to check.</div>}
        {data.flagged.map((r) => (
          <div key={r.id} style={{ borderTop: '1px solid ' + t.border, padding: '10px 0', fontSize: 13, color: t.text }}>
            <div><strong>Flagged referral:</strong> {r.referrer.name} ({r.referrer.email}) → {r.referred.name} ({r.referred.email}), {when(r.created_at)}</div>
            <div style={{ color: '#B45309', margin: '4px 0 6px' }}>{r.flag_reason}</div>
            <button style={btn('go')} disabled={!!busy} onClick={() => act('cl' + r.id, '/referrals/admin/referrals/' + r.id, { decision: 'clear' })}>Looks fine</button>
            <button style={btn('stop')} disabled={!!busy} onClick={() => act('vr' + r.id, '/referrals/admin/referrals/' + r.id, { decision: 'void' })}>Void referral</button>
          </div>
        ))}
        {data.queue.map((r) => (
          <div key={r.id} style={{ borderTop: '1px solid ' + t.border, padding: '10px 0', fontSize: 13, color: t.text }}>
            <div><strong>{r.type === 'jobs' ? r.jobs + ' free job' + (r.jobs === 1 ? '' : 's') : money(r.amount_pence)}</strong> for {r.referrer.name} ({r.referrer.email}): {r.reason}</div>
            <div style={{ color: '#B45309', margin: '4px 0 6px' }}>{r.review_reason}</div>
            <button style={btn('go')} disabled={!!busy} onClick={() => act('ra' + r.id, '/referrals/admin/rewards/' + r.id, { decision: 'approve' })}>Allow</button>
            <button style={btn('stop')} disabled={!!busy} onClick={() => act('rv' + r.id, '/referrals/admin/rewards/' + r.id, { decision: 'void' })}>Void</button>
          </div>
        ))}
      </div>

      <div style={{ ...card, overflowX: 'auto' }}>
        <h3 style={h}>Affiliates ({others.length})</h3>
        {others.length === 0 ? <div style={{ color: t.textMuted, fontSize: 13 }}>No affiliates yet.</div> : (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>{['Affiliate', 'Status', 'Code', 'Referrals', 'Held', 'Payable', 'Paid', 'Stripe', 'Commission %', ''].map((x) => <th key={x} style={th}>{x}</th>)}</tr></thead>
            <tbody>{others.map((a) => (
              <tr key={a.user_id}>
                <td style={td}>{a.user.name}<div style={{ color: t.textMuted, fontSize: 12 }}>{a.user.email}</div></td>
                <td style={td}>{a.status}</td>
                <td style={td}>{a.code || '—'}</td>
                <td style={td}>{a.referrals}</td>
                <td style={td}>{money(a.balances.held)}</td>
                <td style={td}><strong>{money(a.balances.payable)}</strong></td>
                <td style={td}>{money(a.balances.paid)}</td>
                <td style={td}>{a.stripe_ready ? 'Ready' : a.stripe_account_id ? 'Started' : '—'}</td>
                <td style={td}>
                  <input style={{ ...input, width: 64 }} defaultValue={a.commission_pct == null ? '' : a.commission_pct} placeholder={String(a.effective_pct)}
                    onBlur={(e) => { const v = e.target.value.trim(); if (v !== String(a.commission_pct == null ? '' : a.commission_pct)) act('cp' + a.user_id, '/referrals/admin/affiliates/' + a.user_id + '/commission', { pct: v === '' ? null : Number(v) }); }} />
                </td>
                <td style={{ ...td, whiteSpace: 'nowrap' }}>
                  {a.status === 'approved' && data.connect && data.connect.mode === 'test' && !data.payouts_blocked
                    ? <button style={btn()} disabled={!!busy || !a.stripe_ready} title={a.stripe_ready ? 'Send £1 of Stripe test money' : 'They have not finished connecting Stripe yet'} onClick={() => { if (window.confirm('Send £1 of Stripe test money to ' + a.user.name + '? Their commission is not touched.')) act('tt' + a.user_id, '/referrals/admin/affiliates/' + a.user_id + '/test-transfer'); }}>Test £1</button>
                    : a.status === 'approved' && <button style={btn('go')} disabled={!!busy || !a.stripe_ready || a.balances.payable <= 0} onClick={() => { if (window.confirm('Pay ' + money(a.balances.payable) + ' to ' + a.user.name + ' by Stripe transfer?')) act('pay' + a.user_id, '/referrals/admin/affiliates/' + a.user_id + '/payout'); }}>Pay</button>}
                  {a.status === 'approved' && <button style={btn('stop')} disabled={!!busy} onClick={() => act('sp' + a.user_id, '/referrals/admin/affiliates/' + a.user_id, { decision: 'suspend' })}>Suspend</button>}
                  {(a.status === 'suspended' || a.status === 'rejected') && <button style={btn()} disabled={!!busy} onClick={() => act('rs' + a.user_id, '/referrals/admin/affiliates/' + a.user_id, { decision: a.status === 'suspended' ? 'reinstate' : 'approve' })}>{a.status === 'suspended' ? 'Reinstate' : 'Approve'}</button>}
                </td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>

      <div style={{ ...card, overflowX: 'auto' }}>
        <h3 style={h}>Referrals ({data.referrals.length})</h3>
        {data.referrals.length === 0 ? <div style={{ color: t.textMuted, fontSize: 13 }}>No referrals yet.</div> : (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>{['Date', 'Referrer', 'New customer', 'Via', 'Earns', 'Payments', 'Status'].map((x) => <th key={x} style={th}>{x}</th>)}</tr></thead>
            <tbody>{data.referrals.map((r) => (
              <tr key={r.id}>
                <td style={td}>{when(r.created_at)}</td>
                <td style={td}>{r.referrer.name}<div style={{ color: t.textMuted, fontSize: 12 }}>{r.code}</div></td>
                <td style={td}>{r.referred.name}<div style={{ color: t.textMuted, fontSize: 12 }}>{r.referred.email}</div></td>
                <td style={td}>{r.source}</td>
                <td style={td}>{r.reward_type === 'cash' ? 'Commission' : 'Free jobs'}</td>
                <td style={td}>{r.payments ? r.payments + ' · ' + money(r.paid_pence) : '—'}</td>
                <td style={td}>{r.status}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>

      {data.payouts.length > 0 && (
        <div style={{ ...card, overflowX: 'auto' }}>
          <h3 style={h}>Payouts</h3>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>{['Date', 'Affiliate', 'Amount', 'Status', 'Stripe transfer'].map((x) => <th key={x} style={th}>{x}</th>)}</tr></thead>
            <tbody>{data.payouts.map((p) => (
              <tr key={p.id}><td style={td}>{when(p.created_at)}</td><td style={td}>{p.user.name}</td><td style={td}>{money(p.amount_pence)}</td><td style={td}>{p.status === 'test' ? 'test (no real money)' : p.status}{p.mode === 'test' && p.status !== 'test' ? ' (test)' : ''}{p.error ? ': ' + p.error : ''}</td><td style={td}>{p.stripe_transfer_id || '—'}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}

      <div style={card}>
        <h3 style={h}>Programme settings</h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '10px 24px' }}>
          {data.settings.map((s) => (
            <label key={s.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, fontSize: 13, color: t.text }}>
              <span>{s.label}</span>
              <input style={{ ...input, width: 90 }} type="number" min={s.min} max={s.max} step={s.step || 1} value={settings[s.key] ?? ''} onChange={(e) => setSettings((x) => ({ ...x, [s.key]: e.target.value }))} />
            </label>
          ))}
        </div>
        <div style={{ marginTop: 14 }}>
          <button style={btn('go')} disabled={!!busy} onClick={() => act('settings', '/referrals/admin/settings', settings, 'PUT')}>Save settings</button>
          <button style={btn()} disabled={!!busy} onClick={() => act('release', '/referrals/admin/release')}>Land held rewards that are due now</button>
        </div>
      </div>

      <div style={card}>
        <h3 style={h}>Link an account to a referrer by hand</h3>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input style={{ ...input, minWidth: 240 }} placeholder="New customer's email" value={attach.email} onChange={(e) => setAttach((a) => ({ ...a, email: e.target.value }))} />
          <input style={{ ...input, width: 140 }} placeholder="Referral code" value={attach.code} onChange={(e) => setAttach((a) => ({ ...a, code: e.target.value }))} />
          <button style={btn('go')} disabled={!!busy || !attach.email || !attach.code} onClick={() => act('attach', '/referrals/admin/attach', attach)}>Link</button>
        </div>
        <div style={{ fontSize: 12, color: t.textMuted, marginTop: 6 }}>For a builder who forgot to use the link. Payments they make from now on count.</div>
      </div>
    </div>
  );
}
