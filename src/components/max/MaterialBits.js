import React, { useState } from 'react';
import { isNative, hasPlugin } from '../../native/platform';
import { openExternal } from '../../native/openExternal';
import { PackageIcon, ExternalLinkIcon } from '../Icons';
import { fmtMoney2 } from '../../utils/max';

// ═══ Small pieces shared by every live-material-price surface ═══════════════
// The Materials page, the estimate's Materials card and MAX's price cards all
// say the same three things about a price: where it came from (live from the
// merchant's page, an older live price, or a guide figure), how old it is,
// and whether it includes VAT. These keep the wording identical everywhere.

export const STALE_DAYS = 30;

export function ageLabel(days) {
  if (days == null) return null;
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return days + ' days ago';
  if (days < 60) return Math.round(days / 7) + ' weeks ago';
  return Math.round(days / 30) + ' months ago';
}

// basis: 'live' (checked within 30 days) · 'live_stale' (older) · 'guide'
export function PriceBasis({ basis, ageDays, compact = false }) {
  if (!basis) return null;
  if (basis === 'live') {
    return <span className="mat-basis mat-basis--live" title="Read from the merchant's own product page"><i aria-hidden="true" />{compact ? 'Live' : 'Live · ' + (ageLabel(ageDays) || 'recent')}</span>;
  }
  if (basis === 'live_stale') {
    return <span className="mat-basis mat-basis--old" title={'Last read from the merchant more than ' + STALE_DAYS + ' days ago — check before ordering'}>{compact ? 'Older' : 'Checked ' + (ageLabel(ageDays) || 'a while ago')}</span>;
  }
  return <span className="mat-basis mat-basis--guide" title="A typical figure, not checked at the merchant">Guide</span>;
}

export function Thumb({ src, alt, size = 44 }) {
  const [bad, setBad] = useState(false);
  return (
    <span className="mat-thumb" style={{ width: size, height: size }}>
      {src && !bad
        ? <img src={src} alt={alt || ''} loading="lazy" referrerPolicy="no-referrer" onError={() => setBad(true)} />
        : <PackageIcon size={Math.round(size * 0.42)} color="var(--text-muted)" />}
    </span>
  );
}

// A merchant's product page: the in-app browser sheet on the phone when it is
// there, a new tab otherwise.
export function openMerchant(url) {
  if (!url) return;
  if (isNative() && !hasPlugin('Browser')) { window.open(url, '_blank', 'noopener'); return; }
  openExternal(url).catch(() => window.open(url, '_blank', 'noopener'));
}

export function MerchantLink({ url, supplier, children }) {
  if (!url) return null;
  return (
    <a href={url} className="mat-link" target="_blank" rel="noopener noreferrer" onClick={(e) => { e.preventDefault(); openMerchant(url); }}
      title={'Open at ' + (supplier || 'the merchant')}>
      {children || ('View at ' + (supplier || 'merchant'))} <ExternalLinkIcon size={11} />
    </a>
  );
}

// "£13.97 inc VAT · £11.64 ex"
export function ShelfPrice({ price, priceExVat, unit, currency, big = false }) {
  if (price == null) return <span className="mat-price mat-price--none">No price</span>;
  return (
    <span className={'mat-price' + (big ? ' mat-price--big' : '')}>
      <strong>{fmtMoney2(price, currency)}</strong>{unit ? <span className="mat-price__unit">/{unit}</span> : null}
      {priceExVat != null && <span className="mat-price__ex">{fmtMoney2(priceExVat, currency)} ex VAT</span>}
    </span>
  );
}

// Overall freshness of the live prices ("Prices checked today at 4 merchants").
export function FreshnessNote({ status, style }) {
  if (!status) return null;
  const sup = (status.suppliers || []).filter((s) => s.fresh > 0).map((s) => s.supplier);
  const tone = status.state === 'live' ? 'live' : status.state === 'ageing' ? 'old' : 'guide';
  const text = status.state === 'none'
    ? 'No live merchant prices loaded yet — guide prices only.'
    : status.state === 'stale'
      ? 'Live prices were last checked ' + (ageLabel(status.days_since_check) || 'a while ago') + ' — treat them as a guide until they refresh.'
      : 'Prices checked ' + (ageLabel(status.days_since_check) || 'recently') + (sup.length ? ' at ' + sup.join(', ') : '') + ' · ' + (status.fresh_prices || 0) + ' live prices';
  return <div className={'mat-fresh mat-fresh--' + tone} style={style}><i aria-hidden="true" />{text}</div>;
}
