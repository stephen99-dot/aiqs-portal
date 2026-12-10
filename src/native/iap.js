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
import { App as CapApp } from '@capacitor/app';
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

// ── Why are there no App Store prices? ───────────────────────────────────────
// Shown by tapping the "BOQ credits" or "Plans are managed…" notice five
// times (AppStoreCheck). Walks the same chain as fetchStore() and says where
// it stops, so a build without the plugin, a server without /api/apple and
// products Apple will not hand out can be told apart on the phone itself.
// Returns [{ ok, text }].
export async function diagnoseStore() {
  const out = [];
  const say = (ok, text) => out.push({ ok, text });
  if (!isIOS()) { say(false, 'Not running in the iPhone app.'); return out; }
  try {
    const info = await CapApp.getInfo();
    say(true, 'App ' + info.version + ', build ' + info.build);
  } catch (e) { /* version unknown */ }

  if (!hasPlugin('NativePurchases')) {
    say(false, 'This build has no App Store plugin, so it cannot sell anything. It was built from a copy of the project without it: in Terminal, cd ~/aiqs-portal, git pull, npm ci, npm run ios:sync, npx cap open ios, then Play.');
    return out;
  }
  say(true, 'App Store plugin is in this build');

  let server;
  try { server = await apiFetch('/apple/products'); } catch (e) {
    if (e && e.status === 404) say(false, 'The server has no App Store update yet (404). Deploy the latest main on Render.');
    else say(false, 'The server did not answer: ' + ((e && e.message) || 'no connection') + '.');
    return out;
  }
  if (!server || server.enabled === false) {
    say(false, 'App Store sales are switched off on the server (APPLE_IAP_ENABLED is 0 on Render).');
    return out;
  }
  const ids = [...(server.packs || []), ...(server.subscriptions || [])].map((p) => p.id);
  say(true, 'Server ready, asking Apple for ' + ids.length + ' products');

  let products = [];
  try {
    const res = await NativePurchases.getProducts({ productIdentifiers: ids });
    products = ((res && res.products) || []).filter((p) => ids.includes(p.identifier));
  } catch (e) {
    say(false, 'Apple answered with an error: ' + ((e && (e.message || e.errorMessage)) || e) + '.');
    return out;
  }
  // uk.co.theaiqs.portal.max.monthly → max.monthly
  const short = (id) => { const m = /\.(boq\d+|max\w*\.\w+)$/.exec(id); return m ? m[1] : id; };
  const missing = ids.filter((id) => !products.some((p) => p.identifier === id));
  if (products.length) say(true, 'Apple has: ' + products.map((p) => short(p.identifier) + ' ' + (p.priceString || '')).join(', '));
  if (!products.length) {
    say(false, 'Apple returned none of the ' + ids.length + ' products. In App Store Connect check: Business → Paid Apps Agreement says Active; each product says Ready to Submit (not Missing Metadata); the product IDs match exactly. New products can take an hour to appear.');
  } else if (missing.length) {
    say(false, 'Apple is missing: ' + missing.map(short).join(', ') + '. Create them in App Store Connect with exactly these IDs, or finish their price and localization.');
  } else {
    say(true, 'All ' + ids.length + ' products found. Prices show next time the screen opens.');
    storePromise = null;
  }

  // Which App Store the phone buys from, and the currency Apple quoted in.
  let country = '';
  try { const sf = await NativePurchases.getStorefront(); country = (sf && sf.countryCode) || ''; } catch (e) { /* plugin too old to say */ }
  const currency = (products.find((p) => p.currencyCode) || {}).currencyCode || '';
  if (country || currency) say(true, 'App Store country ' + (country || 'not known') + (currency ? ', prices quoted in ' + currency : ''));
  if (currency === 'USD' && country && country !== 'USA') {
    say(true, 'Test builds (TestFlight) often quote US dollars whatever the country. Apple\'s payment sheet and the App Store version charge in the phone\'s own currency.');
  }

  // Purchases Apple has made that the server has not confirmed yet: send
  // each one now and show the server's answer.
  let waiting = null;
  try { const res = await NativePurchases.getUnfinishedTransactions(); waiting = (res && res.transactions) || []; } catch (e) { waiting = null; }
  if (waiting && !waiting.length) say(true, 'No purchases waiting to be added');
  for (const tx of waiting || []) {
    const name = short(String(tx.productIdentifier || 'purchase')) + (tx.environment === 'Sandbox' ? ' (test purchase)' : '');
    try {
      const r = await deliver(tx);
      say(true, 'Waiting purchase ' + name + ' sent: ' + (r && r.state === 'granted' ? r.credits + ' credit' + (r.credits === 1 ? '' : 's') + ' added' : (r && r.state) || 'done'));
      storePromise = null;
    } catch (e) {
      say(false, 'Waiting purchase ' + name + ' not added: ' + ((e && e.message) || 'no answer') + (e && e.status ? ' (' + e.status + ')' : ''));
    }
  }
  return out;
}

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
// StoreKit answers "cancelled" for a real Cancel, and also when signing in to
// the App Store (typing the Apple ID password) breaks into the purchase, which
// TestFlight builds do often. Say so either way, so a tap never ends in silence.
export const NOT_BOUGHT = 'No purchase made, so you have not been charged. If you had just typed your Apple ID password, tap the price again to finish.';

// A purchase StoreKit called cancelled can still have gone through when a
// sign-in broke into it: hand the server one for this product if StoreKit
// holds it. Null when there is none.
async function pickUpLate(productId) {
  const find = async () => {
    const res = await NativePurchases.getUnfinishedTransactions();
    return ((res && res.transactions) || []).find((t) => t && t.productIdentifier === productId && t.jwsRepresentation);
  };
  let tx;
  try {
    tx = await find();
    // StoreKit can take a moment to settle a purchase the sign-in interrupted.
    if (!tx) { await new Promise((r) => setTimeout(r, 2000)); tx = await find(); }
  } catch (e) { return null; }
  if (!tx) return null;
  const out = await deliver(tx);
  storePromise = null;
  // Already added (the transactionUpdated listener got there first): it says so.
  return out && out.state === 'already' ? { cancelled: true, message: '' } : out;
}

// Resolves to the server's reply ({ state, credits, current, … }), or
// { cancelled: true, message } / { pending: true }. Throws with a message to show.
export async function buy(productId) {
  const store = await loadStore();
  const token = store && store.server && store.server.app_account_token;
  let tx;
  try {
    tx = await NativePurchases.purchaseProduct({ productIdentifier: productId, quantity: 1, ...(token ? { appAccountToken: token } : {}) });
  } catch (e) {
    const msg = String((e && (e.message || e.errorMessage)) || e || '');
    if (/cancel/i.test(msg)) return (await pickUpLate(productId)) || { cancelled: true, message: NOT_BOUGHT };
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
