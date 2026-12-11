import React from 'react';
import { CreditCardIcon } from './Icons';
import { purchaseChannel } from '../utils/purchases';
import { AppStorePacks, AppStoreCheck } from './AppStoreBuy';

// Shown inside the app where the website shows Stripe buy buttons.
//
// On an app build with the purchases plugin it is the store's packs (the App
// Store's or Google Play's prices and payment sheet). Anywhere else — an
// older build, or the store having nothing to offer — it states a fact about the balance and
// nothing more: no link, no price, and no mention of buying anywhere else,
// which Apple's reviewers reject under guideline 3.1.1.
export default function NativePurchaseNotice({ compact = false, style, onBought }) {
  // Five taps on it show why there is nothing to buy (AppStoreCheck).
  const notice = <AppStoreCheck><BalanceNotice compact={compact} style={style} /></AppStoreCheck>;
  const channel = purchaseChannel();
  if (channel === 'apple' || channel === 'google') return <AppStorePacks compact={compact} style={style} onBought={onBought} fallback={notice} />;
  return notice;
}

function BalanceNotice({ compact, style }) {
  return (
    <div style={{
      display: 'flex', alignItems: 'flex-start', gap: 10,
      padding: compact ? '10px 12px' : '14px 16px',
      background: 'var(--surface-hover)', border: '1px solid var(--border)',
      borderRadius: 10, color: 'var(--text-secondary)',
      fontSize: compact ? '0.8rem' : '0.86rem', lineHeight: 1.5, ...style,
    }}>
      <CreditCardIcon size={16} color="var(--text-muted)" />
      <div>
        <div style={{ fontWeight: 600, color: 'var(--text-primary)', marginBottom: 2 }}>BOQ credits</div>
        Your balance updates automatically whenever credits are added to your AI QS account.
      </div>
    </div>
  );
}
