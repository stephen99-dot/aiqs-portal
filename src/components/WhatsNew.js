import React, { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../utils/api';
import { openMax } from '../utils/max';
import { canBuy } from '../utils/purchases';
import { Button, IconButton } from '../ui';
import { CoinsIcon, SearchIcon, PackageIcon, SparklesIcon, FilePenIcon, LinkIcon, ArrowRightIcon, ScanIcon } from './Icons';
import '../styles/whatsnew.css';

// ═══ What's new in MAX ══════════════════════════════════════════════════════
// Once per account per release (server/whatsNew.js decides who is due and
// remembers who has seen it), on top of everything else that visit: Layout
// holds the other popups back while it is due. "What's new" in the menu opens
// it again at any time.
//
// Native-safe: no prices and no purchase links. Someone without MAX gets one
// button to the Plans page, and only where this build can sell it (the
// website, or the app through the App Store).

export const WHATS_NEW_OPEN_EVENT = 'aiqs:whats-new-open';
export function openWhatsNew() {
  try { window.dispatchEvent(new CustomEvent(WHATS_NEW_OPEN_EVENT)); } catch (e) { /* old browser */ }
}

export const RELEASE = 'max-2026-12b';

// Each item: what it is, in a line, and where to see it (MAX accounts).
const ITEMS = [
  {
    key: 'job', icon: ScanIcon, title: 'One way to price a job', fresh: true,
    text: 'Price a job: say where it is and what needs done, measure the rooms (a LiDAR scan on a phone that has it, or the sizes), then add another room or price the job. MAX prices the whole job once and the estimate opens, ready to send, with the contract after. Ask MAX in the chat and it sets the job up the same way: scan or measure the rooms, add photos, or price it now.',
    action: { label: 'Price a job', go: '/jobs/new' },
  },
  {
    key: 'live', icon: CoinsIcon, title: 'Live material prices',
    text: 'MAX now costs materials at today\'s prices from Wickes, Screwfix, Toolstation and B&Q, read from their own product pages, so your estimates keep up with the merchants.',
  },
  {
    key: 'ask', icon: SparklesIcon, title: 'Ask MAX what anything costs',
    text: '"How much is a 25kg bag of multi-finish?" MAX answers with the best price today, where it is, and how fresh the price is.',
    action: { label: 'Ask MAX', run: () => openMax({ prompt: 'How much is a 25kg bag of multi-finish plaster?', send: true }) },
  },
  {
    key: 'page', icon: SearchIcon, title: 'Material prices page',
    text: 'Search any product and compare the four merchants side by side, with the date each price was checked.',
    action: { label: 'Open it', go: '/materials' },
  },
  {
    key: 'estimate', icon: PackageIcon, title: 'Materials on every estimate',
    text: 'Each MAX estimate lists the materials it needs at today\'s prices, what each merchant\'s basket comes to, and flags lines that don\'t carry enough for their materials.',
    action: { label: 'Your estimates', go: '/estimates' },
  },
  {
    key: 'contracts', icon: FilePenIcon, title: 'Contracts your client signs online',
    text: 'Turn an estimate into a building contract written to UK law (consumer rights and the 14-day cancellation for homeowners, Construction Act payment terms for businesses). Sign it, send it, and your client signs on their phone. Both of you get the signed PDF.',
    action: { label: 'Make a contract', go: '/estimates' },
  },
  {
    key: 'aitp', icon: LinkIcon, title: 'Straight into AI Trades Pilot',
    text: 'Use AI Trades Pilot? Once your client signs, the job appears there by itself, with the quote, the payment stages and the signed contract.',
  },
];

export default function WhatsNew({ open, auto, onClose }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const hasMax = !!(user && (user.maxEnabled || user.role === 'admin'));

  // Shown is seen: it never comes back by itself, on this device or another.
  useEffect(() => {
    if (!open || !user) return;
    apiFetch('/whats-new/' + RELEASE + '/seen', { method: 'POST' }).catch(() => {});
  }, [open, user]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = ''; };
  }, [open, onClose]);

  if (!open || !user) return null;

  const go = (a) => {
    onClose();
    if (a.go) navigate(a.go);
    else if (a.run) a.run();
  };
  const sellMax = !hasMax && canBuy();

  return (
    <div className="ui-modal-overlay" onClick={onClose}>
      <div className="ui-modal wn" role="dialog" aria-modal="true" aria-labelledby="wn-title" onClick={(e) => e.stopPropagation()}>
        <div className="wn__head">
          <div>
            <div className="wn__kicker"><SparklesIcon size={13} color="currentColor" /> New in MAX · December 2026</div>
            <h2 id="wn-title" className="wn__title">Live material prices, and contracts your clients sign online</h2>
          </div>
          <IconButton onClick={onClose} aria-label="Close">✕</IconButton>
        </div>
        <ul className="wn__list">
          {ITEMS.map((it) => {
            const Icon = it.icon;
            return (
              <li key={it.key} className="wn__item">
                <span className="wn__icon" aria-hidden="true"><Icon size={17} color="currentColor" /></span>
                <div className="wn__body">
                  <div className="wn__item-title">{it.title}{it.fresh && <span className="wn__new">New</span>}</div>
                  <p className="wn__text">{it.text}</p>
                  {hasMax && it.action && (
                    <button type="button" className="wn__go" onClick={() => go(it.action)}>{it.action.label} <ArrowRightIcon size={12} color="currentColor" /></button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        {!hasMax && (
          <p className="wn__note">These are part of MAX.{sellMax ? ' See what each MAX plan includes on the Plans page.' : ' Ask us to switch MAX on for your account.'}</p>
        )}
        <div className="wn__actions">
          <Button variant="ghost" onClick={onClose}>{auto ? 'Got it' : 'Close'}</Button>
          <span className="wn__spacer" />
          {hasMax && <Button onClick={() => go({ go: '/estimates' })}><FilePenIcon size={14} color="currentColor" /> Make a contract</Button>}
          {sellMax && <Button onClick={() => go({ go: '/upgrade' })}>See MAX <ArrowRightIcon size={14} color="currentColor" /></Button>}
        </div>
      </div>
    </div>
  );
}
