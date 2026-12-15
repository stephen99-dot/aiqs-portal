// A referral code picked up from a link (/r/CODE, ?ref=CODE) is kept on this
// device for 60 days, so it still counts if the builder signs up later, signs
// in with Google, or signs up in the app.
import { apiFetch } from './api';

const KEY = 'aiqs-ref';
const KEEP_MS = 60 * 24 * 60 * 60 * 1000;

export function normaliseCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20);
}

export function rememberRef(raw) {
  const code = normaliseCode(raw);
  if (!code) return;
  try { localStorage.setItem(KEY, JSON.stringify({ code, at: Date.now() })); } catch (e) { /* private mode */ }
}

export function pendingRef() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (v && v.code && Date.now() - Number(v.at || 0) < KEEP_MS) return v.code;
  } catch (e) { /* bad value */ }
  return '';
}

export function clearRef() {
  try { localStorage.removeItem(KEY); } catch (e) { /* private mode */ }
}

// Signed in with a code still waiting (Google sign-in, the app): add it to
// the account once. The server refuses old or paying accounts, so this is
// safe to call on every sign-in.
export async function claimPendingRef(source) {
  const code = pendingRef();
  if (!code) return null;
  try {
    const out = await apiFetch('/referrals/claim', { method: 'POST', body: JSON.stringify({ code, source }) });
    clearRef();
    return out;
  } catch (e) {
    // Refused for good (unknown code, already linked, too late): forget it.
    if (e && (e.status === 400 || e.status === 409)) clearRef();
    return null;
  }
}

export function money(pence) {
  const n = Number(pence) || 0;
  return (n < 0 ? '−' : '') + '£' + (Math.abs(n) / 100).toFixed(2);
}
