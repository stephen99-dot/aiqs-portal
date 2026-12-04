// In-app purchases on iPhone (StoreKit 2, through @capgo/native-purchases).
//
// Inside the iOS app BOQ credit packs and the MAX packages are bought through
// Apple — App Store rule 3.1.1 forbids sending the builder to Stripe for
// anything used in the app. The flow for one purchase:
//
//   1. GET /api/apple/products — the product ids, and the account's
//      appAccountToken (a UUID that names this AI QS account on the Apple
//      transaction, so the server always knows whose it is)
//   2. StoreKit shows Apple's purchase sheet; Apple takes the money
//   3. the signed transaction goes to POST /api/apple/purchase, which checks
//      Apple's signature and adds the credits or switches MAX on
//   4. only then is the transaction finished. If step 3 fails (no signal,
//      the app closed), StoreKit keeps it and syncUnfinished() sends it again
//      on the next launch, so nothing paid for is ever lost.
//
// Renewals, cancellations and refunds reach the server from Apple directly
// (App Store Server Notifications); the app only refreshes what it shows.
//
// Live updates can deliver these screens to an older app build that has no
// StoreKit plugin: iapAvailable() is false there and the screens fall back to
// the neutral "credits are managed in your account" notice.
import { registerPlugin } from '@capacitor/core';
import { isIOS, hasPlugin } from './platform';
import { apiFetch } from '../utils/api';

const NativePurchases = registerPlugin('NativePurchases');

export function iapAvailable() {
  return isIOS() && hasPlugin('NativePurchases');
}

// ── The store: the server's catalogue joined to StoreKit's prices ────────────
let storePromise = null;

async function fetchStore() {
  const server = await apiFetch('/apple/products');
  if (!server || server.enabled === false) return { enabled: false, server, products: {} };
  const ids = [...(server.packs || []), ...(server.subscriptions || [])].map((p) => p.id);
  let products = {};
  try {
    const res = await NativePurchases.getProducts({ productIdentifiers: ids });
    for (const p of (res && res.products) || []) products[p.identifier] = p;
  } catch (e) {
    products = {};
  }
  const join = (list) => (list || []).map((p) => ({ ...p, store: products[p.id] || null })).filter((p) => p.store);
  const packs = join(server.packs);
  const subscriptions = join(server.subscriptions);
  return { enabled: packs.length > 0 || subscriptions.length > 0, server, packs, subscriptions, products };
}

// Cached for the session; force after a purchase or a sign-in change.
export function loadStore({ force = false } = {}) {
  if (!iapAvailable()) return Promise.resolve({ enabled: false, packs: [], subscriptions: [] });
  if (!storePromise || force) {
    storePromise = fetchStore().catch((e) => { storePromise = null; throw e; });
  }
  return storePromise;
}
export function forgetStore() { storePromise = null; }

// ── Sending a transaction to the server ──────────────────────────────────────
// Finish (take it out of StoreKit's queue) once the server has answered for
// good: applied, or refused for a reason that will never change. A network
// failure, a server error or being signed out leaves it for next time.
function settled(err) {
  if (!err) return true;
  if (!err.status) return false; // no signal
  if (err.status === 401 || err.status >= 500) return false;
  return true;
}

async function deliver(tx) {
  if (!tx || !tx.jwsRepresentation) throw new Error('Apple did not return the purchase. If you were charged, open the app again and it will be added.');
  let result = null;
  let error = null;
  try {
    result = await apiFetch('/apple/purchase', { method: 'POST', body: JSON.stringify({ signedTransaction: tx.jwsRepresentation }) });
  } catch (e) { error = e; }
  if (settled(error)) {
    try { await NativePurchases.finishTransaction({ transactionId: String(tx.transactionId) }); } catch (e) { /* finished next launch */ }
  }
  if (error) throw error;
  return result;
}

// ── Buying ───────────────────────────────────────────────────────────────────
// Resolves to the server's reply ({ state, credits, current, … }), or
// { cancelled: true } / { pending: true }. Throws with a message to show.
export async function buy(productId) {
  const store = await loadStore();
  const token = store && store.server && store.server.app_account_token;
  let tx;
  try {
    tx = await NativePurchases.purchaseProduct({ productIdentifier: productId, quantity: 1, ...(token ? { appAccountToken: token } : {}) });
  } catch (e) {
    const msg = String((e && (e.message || e.errorMessage)) || e || '');
    if (/cancel/i.test(msg)) return { cancelled: true };
    if (/pending/i.test(msg)) return { pending: true };
    throw new Error(msg && !/unknown error/i.test(msg) ? msg : 'The App Store could not complete the purchase. You have not been charged.');
  }
  const out = await deliver(tx);
  storePromise = null;
  return out;
}

// ── Anything StoreKit still holds: on launch, and as Apple delivers it ──────
// (an Ask to Buy approved later, a purchase whose reply never arrived, a
// renewal while the app was open).
let syncing = null;
export function syncUnfinished() {
  if (!iapAvailable()) return Promise.resolve([]);
  if (syncing) return syncing;
  syncing = (async () => {
    const out = [];
    try {
      const res = await NativePurchases.getUnfinishedTransactions();
      for (const tx of (res && res.transactions) || []) {
        try { out.push(await deliver(tx)); } catch (e) { /* tried again next launch */ }
      }
    } catch (e) { /* plugin unavailable or StoreKit busy */ }
    return out;
  })().finally(() => { syncing = null; });
  return syncing;
}

// Call once, signed in. Returns a function that stops listening.
export function listenForTransactions(onApplied) {
  if (!iapAvailable()) return () => {};
  let handle = null;
  let stopped = false;
  NativePurchases.addListener('transactionUpdated', async (tx) => {
    if (!tx || tx.needsFinish === false) return;
    try {
      const r = await deliver(tx);
      storePromise = null;
      if (onApplied) onApplied(r);
    } catch (e) { /* stays unfinished; syncUnfinished picks it up */ }
  }).then((h) => { if (stopped) h.remove(); else handle = h; }).catch(() => {});
  return () => { stopped = true; if (handle) handle.remove(); };
}

// ── Restore and manage ───────────────────────────────────────────────────────
// Restore brings back a MAX subscription bought with this Apple ID (a new
// phone, a reinstall). Packs are spent once and are not restored.
export async function restore() {
  try { await NativePurchases.restorePurchases(); } catch (e) { /* the list below still works */ }
  const res = await NativePurchases.getPurchases({ onlyCurrentEntitlements: true });
  const signed = ((res && res.purchases) || []).map((p) => p.jwsRepresentation).filter(Boolean);
  const out = await apiFetch('/apple/restore', { method: 'POST', body: JSON.stringify({ signedTransactions: signed }) });
  storePromise = null;
  return out;
}

export function manageSubscriptions() {
  return NativePurchases.manageSubscriptions();
}

// ── Words ────────────────────────────────────────────────────────────────────
// StoreKit's subscription period ({ numberOfUnits, unit: 0 day … 3 year,
// unitString }) → "month", "year", "3 days".
const UNITS = ['day', 'week', 'month', 'year'];
export function periodText(period) {
  if (!period) return '';
  const n = Number(period.numberOfUnits) || 1;
  const unit = UNITS.includes(period.unitString) ? period.unitString : UNITS[Number(period.unit)];
  if (!unit) return '';
  return n === 1 ? unit : n + ' ' + unit + 's';
}

// The free trial this Apple ID can have on a subscription: "7 days",
// "1 month" — or '' when there is none or it has been used.
export function freeTrialText(product) {
  const intro = product && product.introductoryPrice;
  if (!intro || Number(intro.price) !== 0) return '';
  if (product.introEligibility === 1) return ''; // INTRO_ELIGIBILITY_STATUS_INELIGIBLE
  const p = intro.subscriptionPeriod || {};
  const n = (Number(p.numberOfUnits) || 1) * (Number(intro.numberOfPeriods) || 1);
  const unit = UNITS.includes(p.unitString) ? p.unitString : UNITS[Number(p.unit)];
  if (!unit) return 'a free trial';
  if (unit === 'week') return (n * 7) + ' days';
  return n + ' ' + unit + (n === 1 ? '' : 's');
}
