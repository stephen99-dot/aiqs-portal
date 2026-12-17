import React, { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { Card, Button } from '../ui';
import { BellIcon } from './Icons';
import {
  pushAvailable, getPromoConsent, setPromoConsent, notificationPermission, PROMO_CHANGED,
} from '../native/push';

// ═══ News and offers by push — the app's yes/no (server/promoPush.js) ═══════
//
// Apple (guideline 4.5.4) lets an app send promotional notifications only to
// people who said yes in the app, and the app must offer a way to say no. So:
//
//   <PromoPushCard />        on the dashboard, in the app only, until answered
//   <PromoPushMenuToggle />  in the menu, in the app only, to change the answer
//
// Job alerts ("your BoQ is ready") are separate and not affected. On the
// website both render nothing.

function usePromoConsent(enabled) {
  const [consent, setConsent] = useState(undefined); // undefined: not loaded
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    getPromoConsent().then((c) => { if (live) setConsent(c); });
    const onChange = (e) => setConsent(e.detail ? e.detail.consent : undefined);
    window.addEventListener(PROMO_CHANGED, onChange);
    return () => { live = false; window.removeEventListener(PROMO_CHANGED, onChange); };
  }, [enabled]);
  return consent;
}

export function PromoPushCard() {
  const { user } = useAuth();
  const enabled = !!user && user.role !== 'admin' && pushAvailable();
  const consent = usePromoConsent(enabled);
  const [busy, setBusy] = useState(false);
  const [after, setAfter] = useState(null); // what to say once answered
  const [error, setError] = useState('');

  if (!enabled || (consent !== null && !after)) return null;

  async function answer(yes) {
    setBusy(true);
    setError('');
    try {
      await setPromoConsent(yes, 'card');
      if (!yes) { setAfter('no'); return; }
      const perm = await notificationPermission();
      setAfter(perm === 'denied' ? 'blocked' : 'yes');
    } catch (e) {
      setError(e.message || 'Could not save that. Please try again.');
    } finally { setBusy(false); }
  }

  if (after) {
    const text = after === 'yes'
      ? "Thanks. We'll only send the occasional one. You can turn them off any time in the menu."
      : after === 'blocked'
        ? 'Saved. Notifications are switched off for AI QS in your phone\'s Settings, so turn them on there to get these.'
        : 'No problem. You can turn them on any time in the menu.';
    return (
      <Card style={{ marginBottom: 20 }} data-testid="promo-push-card">
        <Card.Body>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <p style={{ margin: 0, flex: 1, color: 'var(--text-secondary)', fontSize: 14 }}>{text}</p>
            <Button variant="ghost" size="sm" onClick={() => setAfter(null)}>OK</Button>
          </div>
        </Card.Body>
      </Card>
    );
  }

  return (
    <Card style={{ marginBottom: 20 }} data-testid="promo-push-card">
      <Card.Body>
        <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start' }}>
          <div style={{
            flex: '0 0 auto', width: 40, height: 40, borderRadius: 12, display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: 'var(--accent-glow, rgba(245,158,11,0.12))', color: 'var(--accent)',
          }}>
            <BellIcon size={20} color="currentColor" />
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 15.5, marginBottom: 4 }}>Tips and offers on your phone?</div>
            <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 14, lineHeight: 1.55 }}>
              Now and then we'll send a notification about new features and offers from AI QS. Job alerts come either way.
              You can turn this off any time in the menu.
            </p>
            {error && <p role="alert" style={{ margin: '8px 0 0', color: 'var(--danger)', fontSize: 13 }}>{error}</p>}
            <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
              <Button size="sm" disabled={busy} onClick={() => answer(true)}>Yes, send them</Button>
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => answer(false)}>No thanks</Button>
            </div>
          </div>
        </div>
      </Card.Body>
    </Card>
  );
}

export function PromoPushMenuToggle() {
  const { user } = useAuth();
  const enabled = !!user && pushAvailable();
  const consent = usePromoConsent(enabled);
  const [busy, setBusy] = useState(false);
  if (!enabled || consent === undefined) return null;
  const on = consent === true;
  return (
    <button
      type="button" className="ui-nav-item" style={{ marginBottom: 2 }} disabled={busy}
      role="switch" aria-checked={on} data-testid="promo-push-toggle"
      onClick={async () => {
        setBusy(true);
        try {
          await setPromoConsent(!on, 'menu');
          if (!on && (await notificationPermission()) === 'denied') {
            window.alert("Saved. Notifications are switched off for AI QS in your phone's Settings, so turn them on there to get these.");
          }
        } catch (e) { window.alert(e.message || 'Could not save that. Please try again.'); }
        finally { setBusy(false); }
      }}
    >
      <BellIcon size={15} color="currentColor" />
      <span style={{ flex: 1, textAlign: 'left' }}>News and offers</span>
      <span style={{ fontSize: 12, fontWeight: 700, color: on ? 'var(--accent)' : 'var(--text-muted)' }}>{on ? 'On' : 'Off'}</span>
    </button>
  );
}
