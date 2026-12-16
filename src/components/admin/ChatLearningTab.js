import React, { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '../../utils/api';

// Admin → Chat learning (server/chatLearning.js): questions the portal's AI
// Chat could not answer well, grouped by topic with a drafted answer. Nothing
// reaches either assistant until it is approved here. Personal details are
// stripped before anything is stored, and askers are counted, not named.

const STATUS_TABS = [
  { key: 'pending', label: 'Waiting' },
  { key: 'approved', label: 'Approved' },
  { key: 'covered', label: 'Already covered' },
  { key: 'rejected', label: 'Rejected' },
];
const KIND_LABELS = { unanswered: 'not answered', not_in_facts: 'not in the facts', corrected: 'corrected by the user' };
const ANSWER_MAX = 700;

function when(raw) {
  if (!raw) return '';
  const d = new Date(String(raw).replace(' ', 'T') + (/[zZ]$/.test(String(raw)) ? '' : 'Z'));
  return isNaN(d) ? '' : d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export default function ChatLearningTab({ t }) {
  const [status, setStatus] = useState('pending');
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [audiences, setAudiences] = useState({});
  const [showFiltered, setShowFiltered] = useState(false);

  function flash(text, type) { setMsg({ text, type: type || 'success' }); setTimeout(() => setMsg(null), 6000); }
  const load = useCallback((st) => {
    setBusy((b) => b || 'load');
    apiFetch('/admin/chat-learning?status=' + st)
      .then((d) => setData(d))
      .catch((e) => flash(e.message || 'Could not load the queue', 'error'))
      .finally(() => setBusy((b) => (b === 'load' ? '' : b)));
  }, []);
  useEffect(() => { load(status); }, [load, status]);

  async function group() {
    setBusy('group');
    try {
      const r = await apiFetch('/admin/chat-learning/group', { method: 'POST' });
      flash(r.events ? 'Grouped ' + r.events + ' question' + (r.events === 1 ? '' : 's') + ' into ' + r.groups + ' topic' + (r.groups === 1 ? '' : 's') + '.' : 'Nothing new to group.');
      load(status);
    } catch (e) { flash(e.message || 'Grouping failed', 'error'); }
    finally { setBusy(''); }
  }

  async function review(s, action) {
    const answer = drafts[s.id] != null ? drafts[s.id] : (s.answer || s.draft_answer || '');
    const audience = audiences[s.id] || s.audience || 'portal';
    setBusy(s.id);
    try {
      await apiFetch('/admin/chat-learning/' + s.id + '/review', { method: 'POST', body: JSON.stringify({ action, answer, audience }) });
      flash(action === 'approve' ? 'Approved — the assistant uses it from the next question.' : action === 'reopen' ? 'Moved back to Waiting.' : action === 'covered' ? 'Marked as already covered.' : 'Rejected.');
      load(status);
    } catch (e) { flash(e.message || 'Could not save that', 'error'); }
    finally { setBusy(''); }
  }

  const card = { background: t.card, border: '1px solid ' + t.border, borderRadius: 14, padding: 20, boxShadow: t.shadowSm };
  const h3 = { fontSize: 15, fontWeight: 600, color: t.text, margin: '0 0 6px' };
  const sub = { fontSize: 13, color: t.textMuted, margin: '0 0 12px', lineHeight: 1.5 };
  const btn = (kind) => ({
    padding: '8px 14px', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1,
    border: '1px solid ' + (kind === 'plain' ? t.border : 'transparent'),
    background: kind === 'primary' ? t.accent : t.surfaceHover,
    color: kind === 'primary' ? t.accentText : t.text,
  });
  const chip = { display: 'inline-block', padding: '2px 8px', borderRadius: 999, fontSize: 11, fontWeight: 600, background: t.surfaceHover, color: t.textSecondary, marginRight: 6 };

  if (!data) return <div style={{ color: t.textMuted, fontSize: 13 }}>{busy === 'load' ? 'Loading…' : 'Nothing to show yet.'}</div>;

  const counts = data.counts || {};
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {msg && <div style={{ padding: '10px 14px', borderRadius: 10, fontSize: 13, background: msg.type === 'error' ? 'var(--danger-bg)' : 'var(--success-bg, ' + t.surface + ')', color: msg.type === 'error' ? (t.danger || '#DC2626') : t.text, border: '1px solid ' + t.border }}>{msg.text}</div>}

      <div style={card}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ maxWidth: 640 }}>
            <h3 style={h3}>Chat learning</h3>
            <p style={{ ...sub, margin: 0 }}>
              Questions about AI QS that the AI Chat did not answer, answered from outside its facts, or was told it got wrong — grouped by topic each week with a drafted answer.
              Nothing is used until you approve it. Personal details are removed before anything is stored.
            </p>
          </div>
          <button type="button" style={btn('plain')} disabled={!!busy} onClick={group}>
            {busy === 'group' ? 'Grouping…' : 'Group new questions now' + (data.ungrouped ? ' (' + data.ungrouped + ')' : '')}
          </button>
        </div>
        <p style={{ ...sub, margin: '10px 0 0', fontSize: 12 }}>
          {data.last_run ? 'Last grouped ' + when(data.last_run.ran_at) + (data.last_run.error ? ' — failed: ' + data.last_run.error : '') : 'Not grouped yet.'}
          {data.enabled === false ? ' · Collecting is switched off on the server (CHAT_LEARNING=0).' : ''}
        </p>
      </div>

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {STATUS_TABS.map((s) => (
          <button key={s.key} type="button" onClick={() => setStatus(s.key)} style={{ ...btn(status === s.key ? 'primary' : 'plain'), opacity: 1 }}>
            {s.label}{counts[s.key] ? ' · ' + counts[s.key] : ''}
          </button>
        ))}
      </div>

      {(data.suggestions || []).length === 0 && (
        <div style={{ ...card, color: t.textMuted, fontSize: 13 }}>
          {status === 'pending' ? 'Nothing waiting.' + (data.ungrouped ? ' ' + data.ungrouped + ' new question' + (data.ungrouped === 1 ? ' is' : 's are') + ' not grouped yet.' : '') : 'None here.'}
        </div>
      )}

      {(data.suggestions || []).map((s) => {
        const value = drafts[s.id] != null ? drafts[s.id] : (s.answer || s.draft_answer || '');
        const audience = audiences[s.id] || s.audience || 'portal';
        const needsInput = /^NEEDS INPUT:/i.test(value.trim());
        const editable = s.status === 'pending' || s.status === 'approved';
        return (
          <div key={s.id} style={card}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12, color: t.textMuted, marginBottom: 4 }}>{s.topic}</div>
                <h3 style={{ ...h3, margin: '0 0 8px' }}>{s.question}</h3>
              </div>
              <div style={{ fontSize: 12, color: t.textMuted, whiteSpace: 'nowrap', textAlign: 'right' }}>
                {s.event_count} time{s.event_count === 1 ? '' : 's'} · {s.asker_count || 1} {s.asker_count === 1 ? 'person' : 'people'}
              </div>
            </div>
            <div style={{ marginBottom: 10 }}>
              {Object.entries(s.kinds || {}).map(([k, n]) => <span key={k} style={chip}>{KIND_LABELS[k] || k} · {n}</span>)}
            </div>
            {(s.examples || []).length > 0 && (
              <div style={{ fontSize: 12.5, color: t.textSecondary, marginBottom: 12, lineHeight: 1.55 }}>
                {s.examples.map((e, i) => <div key={i}>“{e}”</div>)}
              </div>
            )}
            {editable ? (
              <>
                <textarea
                  value={value}
                  onChange={(e) => setDrafts((d) => ({ ...d, [s.id]: e.target.value }))}
                  rows={4}
                  style={{ width: '100%', boxSizing: 'border-box', font: 'inherit', fontSize: 13, padding: 10, borderRadius: 8, border: '1px solid ' + (needsInput ? (t.warning || '#D97706') : t.border), background: t.surface, color: t.text, resize: 'vertical' }}
                />
                <div style={{ fontSize: 11.5, color: value.length > ANSWER_MAX ? (t.danger || '#DC2626') : t.textMuted, margin: '4px 0 10px' }}>
                  {needsInput ? 'Write the answer — the facts did not cover this. ' : ''}{value.length}/{ANSWER_MAX} characters. The assistant puts it in its own words.
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <label style={{ fontSize: 13, color: t.textSecondary }}>
                    Use in{' '}
                    <select value={audience} onChange={(e) => setAudiences((a) => ({ ...a, [s.id]: e.target.value }))} style={{ font: 'inherit', padding: '4px 6px', borderRadius: 6, border: '1px solid ' + t.border, background: t.surface, color: t.text }}>
                      <option value="portal">the portal chat only</option>
                      <option value="both">the portal chat and the website chatbot</option>
                    </select>
                  </label>
                  <span style={{ flex: 1 }} />
                  {s.status === 'pending' && <button type="button" style={btn('plain')} disabled={!!busy} onClick={() => review(s, 'covered')}>Already covered</button>}
                  {s.status === 'pending' && <button type="button" style={btn('plain')} disabled={!!busy} onClick={() => review(s, 'reject')}>Reject</button>}
                  {s.status === 'approved' && <button type="button" style={btn('plain')} disabled={!!busy} onClick={() => review(s, 'reopen')}>Stop using</button>}
                  <button type="button" style={btn('primary')} disabled={!!busy || needsInput || !value.trim() || value.length > ANSWER_MAX} onClick={() => review(s, 'approve')}>
                    {s.status === 'approved' ? 'Save answer' : 'Approve'}
                  </button>
                </div>
              </>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 12.5, color: t.textMuted, flex: 1 }}>{s.status === 'covered' ? 'Marked as already covered' : 'Rejected'}{s.reviewed_at ? ' · ' + when(s.reviewed_at) : ''}</span>
                <button type="button" style={btn('plain')} disabled={!!busy} onClick={() => review(s, 'reopen')}>Move back to Waiting</button>
              </div>
            )}
          </div>
        );
      })}

      <div style={card}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <div>
            <h3 style={h3}>Caught by the price filter</h3>
            <p style={{ ...sub, margin: 0 }}>Messages that got the "pricing is MAX's job" reply instead of an answer: {data.filtered_week || 0} in the last 7 days. Check it is not catching questions it should let through.</p>
          </div>
          <button type="button" style={btn('plain')} onClick={() => setShowFiltered((v) => !v)}>{showFiltered ? 'Hide' : 'Show latest'}</button>
        </div>
        {showFiltered && (
          <div style={{ marginTop: 10 }}>
            {(data.filtered || []).length === 0 && <div style={{ fontSize: 13, color: t.textMuted }}>None yet.</div>}
            {(data.filtered || []).map((f) => (
              <div key={f.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '8px 0', borderTop: '1px solid ' + t.border, fontSize: 13 }}>
                <span style={{ color: t.text }}>“{f.question}”</span>
                <span style={{ color: t.textMuted, whiteSpace: 'nowrap', fontSize: 12 }}>{when(f.created_at)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
