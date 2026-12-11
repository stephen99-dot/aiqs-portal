import React, { useEffect, useState, useCallback, useRef } from 'react';
import { Button, useToast } from '../ui';
import { useAuth } from '../context/AuthContext';
import { loadStore, buy, restore, diagnoseStore, storeKind } from '../native/iap';
import { isNative, isAndroid } from '../native/platform';
import { openExternal } from '../native/openExternal';
import { announceCreditsChanged } from '../utils/creditsEvents';
import { TERMS_URL, PRIVACY_URL } from './TermsTick';
import { ZapIcon } from './Icons';

// ═══ Buying inside the phone apps, through the App Store or Google Play ═══════
// The store's own prices (in the buyer's currency) and its payment sheet.
// Used where the website shows Stripe buttons: see NativePurchaseNotice (BOQ
// packs) and UpgradePage (MAX). Nothing here ever mentions or links to
// another way to pay — App Store rule 3.1.1, Google Play's payments policy.
const onGoogle = () => storeKind() === 'google';

// The store, loaded once per screen. status: loading | ready | off
export function useAppStore() {
  const [state, setState] = useState({ status: 'loading', store: null });
  const reload = useCallback((force) => {
    loadStore({ force: !!force })
      .then((store) => setState({ status: store && store.enabled ? 'ready' : 'off', store }))
      .catch(() => setState({ status: 'off', store: null }));
  }, []);
  useEffect(() => { reload(false); }, [reload]);
  return { ...state, reload };
}

// Apple's standard licence (EULA): App Store subscriptions are sold under it,
// and the App Store description links to it too (App Review, rule 3.1.2).
export const APPLE_EULA_URL = 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/';

// Apple wants these in the app wherever something is sold (rule 3.1.2).
// Google Play has no licence of its own to link: the Terms and Privacy Policy.
export function AppStoreLegal({ style }) {
  const link = (url, label) => (
    <button type="button" className="appstore-legal__link" onClick={() => openExternal(url)}>{label}</button>
  );
  return (
    <div className="appstore-legal" style={style}>
      {!onGoogle() && <>{link(APPLE_EULA_URL, 'Terms of Use (EULA)')} · </>}{link(TERMS_URL, 'Terms & Conditions')} · {link(PRIVACY_URL, 'Privacy Policy')}
    </div>
  );
}

function perCredit(product, credits) {
  if (!product || !(credits > 1) || !(Number(product.price) > 0) || !product.currencyCode) return '';
  try { return new Intl.NumberFormat('en-GB', { style: 'currency', currency: product.currencyCode }).format(product.price / credits) + ' each'; } catch (e) { return ''; }
}

// The BOQ packs. `fallback` is shown when the App Store has nothing to offer
// (products not set up yet, StoreKit unavailable, switched off on the server).
export function AppStorePacks({ compact = false, fallback = null, onBought, style }) {
  const { status, store } = useAppStore();
  const { refreshUser } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState('');

  if (status === 'loading') return <div className="appstore-packs appstore-packs--loading" style={style}>Loading prices from {onGoogle() ? 'Google Play' : 'the App Store'}…</div>;
  if (status !== 'ready' || !store.packs.length) return fallback;

  const purchase = async (pack) => {
    if (busy) return;
    setBusy(pack.id);
    try {
      const r = await buy(pack.id);
      if (r && r.cancelled) { if (r.message) toast.show(r.message); return; }
      if (r && r.pending) { toast.show(onGoogle() ? 'Waiting for the payment to clear — the credits arrive as soon as Google Play confirms it.' : 'Waiting for approval — the credits arrive as soon as the purchase is approved.'); return; }
      const added = r && r.credits ? r.credits : pack.credits;
      const balance = r && r.current && r.current.credits != null ? r.current.credits : null;
      toast.success(added + ' BOQ credit' + (added === 1 ? '' : 's') + ' added' + (balance != null ? ' — you have ' + balance + ' now.' : '.'));
      announceCreditsChanged({ credits: balance });
      refreshUser && refreshUser();
      if (onBought) onBought(r);
    } catch (e) {
      toast.error(e.message || 'The purchase did not go through. You have not been charged.');
    } finally { setBusy(''); }
  };

  return (
    <div className={'appstore-packs' + (compact ? ' appstore-packs--compact' : '')} style={style}>
      <div className="appstore-packs__list">
        {store.packs.map((pack) => {
          const each = perCredit(pack.store, pack.credits);
          return (
            <button key={pack.id} type="button" className="appstore-pack" onClick={() => purchase(pack)} disabled={!!busy}>
              <span className="appstore-pack__name"><ZapIcon size={13} color="var(--accent)" /> {pack.name}</span>
              <span className="appstore-pack__price">{busy === pack.id ? 'One moment…' : pack.store.priceString}</span>
              {!compact && each && <span className="appstore-pack__each">{each}</span>}
            </button>
          );
        })}
      </div>
      {/* Five taps on the fine print open the App Store check (AppStoreCheck). */}
      <AppStoreCheck>
        <div className="appstore-packs__fine">
          {onGoogle() ? 'Paid through Google Play.' : 'Paid with your Apple ID.'} One credit is one BOQ; credits never expire and are added to your account straight away.
        </div>
      </AppStoreCheck>
      {!compact && <AppStoreLegal />}
    </div>
  );
}

// Tap the wrapped notice five times to see why the App Store has nothing to
// sell here (diagnoseStore). Hidden: nothing hints at it, and it only lists
// facts about this build, the server and Apple's answer.
export function AppStoreCheck({ children }) {
  const taps = useRef([]);
  const [lines, setLines] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try { setLines(await diagnoseStore()); } catch (e) { setLines([{ ok: false, text: (e && e.message) || String(e) }]); } finally { setBusy(false); }
  };
  const tap = () => {
    if (!isNative() || busy) return;
    const now = Date.now();
    taps.current = taps.current.filter((t) => now - t < 4000).concat(now);
    if (taps.current.length >= 5) { taps.current = []; run(); }
  };
  return (
    <div className="appstore-check-wrap">
      <div onClick={tap}>{children}</div>
      {(busy || lines) && (
        <div className="appstore-check" role="status">
          <div className="appstore-check__title">{isAndroid() ? 'Google Play check' : 'App Store check'}</div>
          {busy && !lines && <div className="appstore-check__line">Checking…</div>}
          {lines && lines.map((l, i) => (
            <div key={i} className={'appstore-check__line' + (l.ok ? '' : ' appstore-check__line--bad')}>{l.ok ? '✓' : '✗'} {l.text}</div>
          ))}
          <div className="appstore-check__actions">
            <button type="button" className="appstore-legal__link" onClick={run} disabled={busy}>{busy ? 'Checking…' : 'Check again'}</button>
            <button type="button" className="appstore-legal__link" onClick={() => setLines(null)}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}

// A plain "Restore purchases" link (MAX bought with this Apple ID or Google
// account).
export function RestoreButton({ onRestored, size = 'sm', variant = 'ghost' }) {
  const toast = useToast();
  const { refreshUser } = useAuth();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const r = await restore();
      if (r && r.restored) toast.success(r.message || 'Restored.');
      else toast.show((r && r.message) || (onGoogle() ? 'Nothing to restore for this Google account.' : 'Nothing to restore for this Apple ID.'));
      refreshUser && refreshUser();
      if (onRestored) onRestored(r);
    } catch (e) {
      toast.error(e.message || (onGoogle() ? 'Could not reach Google Play. Try again in a moment.' : 'Could not reach the App Store. Try again in a moment.'));
    } finally { setBusy(false); }
  };
  return <Button size={size} variant={variant} onClick={run} disabled={busy}>{busy ? (onGoogle() ? 'Checking with Google Play…' : 'Checking with Apple…') : 'Restore purchases'}</Button>;
}

export default AppStorePacks;
