import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { apiFetch } from '../utils/api';
import { isNative } from '../native/platform';
import { openExternal } from '../native/openExternal';
import { XIcon } from './Icons';

// ═══ Announcements — admin-written popups (server/announcements.js) ═════════
//
// Mounted once in Layout. On the dashboard it asks the server for the live
// announcement this customer is due, if any, and shows it once nothing else
// is on screen (the Trustpilot ask, What's new, the country question...).
// Closing it — the button or "Not now" — is saved against the account, so it
// does not come back on another device. Admins write and preview them in
// Admin → Announcements; they are never shown one here.

const OTHER_OVERLAYS = '.ui-modal-overlay, [aria-modal="true"], [data-overlay]';
// Shown or closed in this page load: not asked for again until a reload.
const handled = new Set();

// The card itself: used by the popup and by the admin preview.
export function AnnouncementCard({ a, onPrimary, onClose, titleId = 'announcement-title' }) {
  const { t, mode } = useTheme();
  const dark = mode === 'dark';
  return (
    <div style={{
      position: 'relative', width: 'min(440px, calc(100vw - 32px))', maxHeight: 'calc(100dvh - 48px)', overflowY: 'auto',
      background: dark ? '#111827' : '#FFFFFF', borderRadius: 18,
      border: '1px solid ' + (dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)'),
      boxShadow: dark ? '0 24px 64px rgba(0,0,0,0.4)' : '0 24px 64px rgba(15,23,42,0.24)',
    }}>
      <div style={{
        padding: a.highlight ? '30px 24px 22px' : '18px 24px 0', textAlign: 'center',
        background: a.highlight ? 'radial-gradient(120% 90% at 50% 0%, rgba(245,158,11,0.28), rgba(245,158,11,0) 70%), #0A0F1C' : 'transparent',
        borderRadius: '18px 18px 0 0',
      }}>
        <button type="button" onClick={onClose} aria-label="Close" style={{
          position: 'absolute', top: 10, right: 10, background: 'none', border: 'none', cursor: 'pointer', padding: 6, lineHeight: 0,
        }}>
          <XIcon size={18} color={a.highlight ? '#94A3B8' : t.textMuted} />
        </button>
        {a.highlight && (
          <div style={{ fontSize: 40, fontWeight: 800, letterSpacing: '-0.02em', lineHeight: 1.1, color: '#FBBF24' }}>{a.highlight}</div>
        )}
      </div>
      <div style={{ padding: '18px 24px 20px', textAlign: 'center' }}>
        <div id={titleId} style={{ fontSize: 20, fontWeight: 800, color: t.text, lineHeight: 1.25 }}>{a.title}</div>
        {a.body && <div style={{ fontSize: 14.5, color: t.textSecondary, marginTop: 10, lineHeight: 1.6, whiteSpace: 'pre-line' }}>{a.body}</div>}
        {a.button_label && (
          <button type="button" onClick={onPrimary} style={{
            display: 'block', width: '100%', marginTop: 20, padding: '13px 16px', borderRadius: 12, border: 'none', cursor: 'pointer',
            background: t.accent, color: t.accentText, fontSize: 15, fontWeight: 700,
          }}>{a.button_label}</button>
        )}
        <button type="button" onClick={onClose} style={{
          marginTop: 10, background: 'none', border: 'none', cursor: 'pointer', color: t.textMuted, fontSize: 14, fontWeight: 600, padding: 8,
        }}>{a.button_label ? 'Not now' : 'OK'}</button>
      </div>
    </div>
  );
}

// Where the button goes: a portal page in the router, anything else outside.
export function followLink(link, navigate) {
  if (!link) return;
  if (link.startsWith('/')) { navigate(link); return; }
  if (isNative()) openExternal(link).catch(() => {});
  else window.open(link, '_blank', 'noopener');
}

export default function AnnouncementPopup() {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [a, setA] = useState(null);
  const showing = useRef(false);
  showing.current = !!a;
  const onDashboard = location.pathname === '/dashboard';
  const placement = isNative() ? 'app' : 'web';

  useEffect(() => {
    if (!user || !onDashboard || showing.current) return undefined;
    let cancelled = false;
    let timer = null;
    apiFetch('/announcements/next?placement=' + placement)
      .then((r) => {
        const next = r && r.announcement;
        if (cancelled || !next || handled.has(next.id)) return;
        let tries = 0;
        const attempt = () => {
          if (cancelled) return;
          // Something else is up: wait for it, then give up until next time.
          if (document.querySelector(OTHER_OVERLAYS)) {
            tries += 1;
            if (tries < 20) timer = setTimeout(attempt, 2000);
            return;
          }
          handled.add(next.id);
          setA(next);
          apiFetch('/announcements/' + next.id + '/seen', { method: 'POST', body: JSON.stringify({ placement }) }).catch(() => {});
        };
        timer = setTimeout(attempt, 2500);
      })
      .catch(() => {});
    return () => { cancelled = true; clearTimeout(timer); };
  }, [user, onDashboard, placement]);

  // Lock the page behind it; Escape is "Not now".
  useEffect(() => {
    if (!a) return undefined;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => { if (e.key === 'Escape') finish('dismissed'); };
    window.addEventListener('keydown', onKey);
    return () => { document.body.style.overflow = prev; window.removeEventListener('keydown', onKey); };
  });

  function finish(outcome) {
    const cur = a;
    if (!cur) return;
    setA(null);
    apiFetch('/announcements/' + cur.id + '/close', { method: 'POST', body: JSON.stringify({ outcome }) }).catch(() => {});
    if (outcome === 'clicked') followLink(cur.button_link, navigate);
  }

  if (!a) return null;
  return (
    <div
      data-overlay="announcement"
      role="dialog"
      aria-modal="true"
      aria-labelledby="announcement-title"
      onClick={(e) => { if (e.target === e.currentTarget) finish('dismissed'); }}
      style={{
        position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(10,15,28,0.62)', backdropFilter: 'blur(3px)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: 'calc(16px + var(--safe-top, 0px)) 16px calc(16px + var(--safe-bottom, 0px))',
      }}
    >
      <AnnouncementCard a={a} onPrimary={() => finish('clicked')} onClose={() => finish('dismissed')} />
    </div>
  );
}
