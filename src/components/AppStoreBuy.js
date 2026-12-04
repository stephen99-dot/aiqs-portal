import React, { useEffect, useState, useCallback } from 'react';
import { Button, useToast } from '../ui';
import { useAuth } from '../context/AuthContext';
import { loadStore, buy, restore } from '../native/iap';
import { openExternal } from '../native/openExternal';
import { announceCreditsChanged } from '../utils/creditsEvents';
import { TERMS_URL, PRIVACY_URL } from './TermsTick';
import { ZapIcon } from './Icons';

// ═══ Buying inside the iOS app, through Apple ════════════════════════════════
// The App Store's own prices (in the buyer's currency, from StoreKit) and
// Apple's purchase sheet. Used where the website shows Stripe buttons: see
// NativePurchaseNotice (BOQ packs) and UpgradePage (MAX). Nothing here ever
// mentions or links to another way to pay — App Store rule 3.1.1.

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

// Apple wants both in the app wherever something is sold (rule 3.1.2).
export function AppStoreLegal({ style }) {
  const link = (url, label) => (
    <button type="button" className="appstore-legal__link" onClick={() => openExternal(url)}>{label}</button>
  );
  return (
    <div className="appstore-legal" style={style}>
      {link(TERMS_URL, 'Terms of Use')} · {link(PRIVACY_URL, 'Privacy Policy')}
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

  if (status === 'loading') return <div className="appstore-packs appstore-packs--loading" style={style}>Loading prices from the App Store…</div>;
  if (status !== 'ready' || !store.packs.length) return fallback;

  const purchase = async (pack) => {
    if (busy) return;
    setBusy(pack.id);
    try {
      const r = await buy(pack.id);
      if (r && r.cancelled) return;
      if (r && r.pending) { toast.show('Waiting for approval — the credits arrive as soon as the purchase is approved.'); return; }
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
      <div className="appstore-packs__fine">
        Paid with your Apple ID. One credit is one BOQ; credits never expire and are added to your account straight away.
      </div>
      {!compact && <AppStoreLegal />}
    </div>
  );
}

// A plain "Restore purchases" link (MAX bought with this Apple ID).
export function RestoreButton({ onRestored, size = 'sm', variant = 'ghost' }) {
  const toast = useToast();
  const { refreshUser } = useAuth();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const r = await restore();
      if (r && r.restored) toast.success(r.message || 'Restored.');
      else toast.show((r && r.message) || 'Nothing to restore for this Apple ID.');
      refreshUser && refreshUser();
      if (onRestored) onRestored(r);
    } catch (e) {
      toast.error(e.message || 'Could not reach the App Store. Try again in a moment.');
    } finally { setBusy(false); }
  };
  return <Button size={size} variant={variant} onClick={run} disabled={busy}>{busy ? 'Checking with Apple…' : 'Restore purchases'}</Button>;
}

export default AppStorePacks;
