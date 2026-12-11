// In-app purchases in the phone apps, through @capgo/native-purchases:
// StoreKit 2 on iPhone, Google Play Billing on Android.
//
// Inside the apps BOQ credit packs and the MAX packages are bought through the
// store the app came from — App Store rule 3.1.1 and Google Play's payments
// policy both forbid sending the builder to Stripe for anything used in the
// app. The flow for one purchase:
//
//   1. GET /api/apple/products or /api/google/products — the product ids, and
//      the account's token (a UUID that names this AI QS account on the
//      purchase: Apple's appAccountToken, Google's obfuscated account id), so
//      the server always knows whose it is
//   2. the store shows its own payment sheet and takes the money
//   3. the purchase goes to the server (Apple: the signed transaction, POST
//      /api/apple/purchase; Google: the purchase token, POST
//      /api/google/purchase), which checks it with the store and adds the
//      credits or switches MAX on
//   4. only then is it finished (Apple), or consumed / acknowledged (Google).
//      If step 3 fails (no signal, the app closed), the store keeps it and
//      syncUnfinished() sends it again on the next launch, so nothing paid
//      for is ever lost. Google refunds a purchase nobody acknowledges within
//      three days, so one the server refuses for good is left alone.
//
// Renewals, cancellations and refunds reach the server from the stores
// directly (App Store Server Notifications, Google's Real-time developer
// notifications); the app only refreshes what it shows.
//
// Live updates can deliver these screens to an older app build that has no
// purchases plugin: iapAvailable() is false there and the screens fall back
// to the neutral "credits are managed in your account" notice.
import { registerPlugin } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { isIOS, isAndroid, hasPlugin } from './platform';
import { apiFetch } from '../utils/api';

const NativePurchases = registerPlugin('NativePurchases');

// 'apple' | 'google' | null — the store this app build sells through.
export function storeKind() {
  if (!hasPlugin('NativePurchases')) return null;
  if (isIOS()) return 'apple';
  if (isAndroid()) return 'google';
  return null;
}
export function iapAvailable() { return storeKind() !== null; }
const google = () => storeKind() === 'google';
const api = () => (google() ? '/google' : '/apple');
const errText = (e) => String((e && (e.message || e.errorMessage)) || e || '');
const errCode = (e) => String((e && e.code) || '');

// ── The store: the server's catalogue joined to the store's prices ───────────
let storePromise = null;

// Google lists a subscription once per base plan and offer: pick this
// product's base plan, with its free-trial offer when Google offers one (it
// only lists offers this Google account can have).
function pickGoogleOffer(entries, sub) {
  const mine = entries.filter((e) => e.planIdentifier === sub.id && (!sub.base_plan || e.identifier === sub.base_plan));
  const trial = mine.find((e) => e.offerId && e.introductoryPrice && Number(e.introductoryPrice.price) === 0);
  const base = mine.find((e) => !e.offerId);
  const pick = trial || base || mine[0];
  return pick ? { ...pick, identifier: sub.id, basePlan: pick.identifier } : null;
}

async function storeProducts(server) {
  const packIds = (server.packs || []).map((p) => p.id);
  const subIds = (server.subscriptions || []).map((p) => p.id);
  const products = {};
  if (!google()) {
    const res = await NativePurchases.getProducts({ productIdentifiers: [...packIds, ...subIds] });
    for (const p of (res && res.products) || []) products[p.identifier] = p;
    return products;
  }
  // Google: one-time products and subscriptions are asked for separately, and
  // "none found" comes back as an error.
  const [packs, subs] = await Promise.all([
    packIds.length ? NativePurchases.getProducts({ productIdentifiers: packIds, productType: 'inapp' }).catch(() => null) : null,
    subIds.length ? NativePurchases.getProducts({ productIdentifiers: subIds, productType: 'subs' }).catch(() => null) : null,
  ]);
  for (const p of (packs && packs.products) || []) if (!products[p.identifier]) products[p.identifier] = p;
  const entries = (subs && subs.products) || [];
  for (const s of server.subscriptions || []) { const p = pickGoogleOffer(entries, s); if (p) products[s.id] = p; }
  return products;
}

async function fetchStore() {
  const server = await apiFetch(api() + '/products');
  if (!server || server.enabled === false) return { enabled: false, kind: storeKind(), server, products: {} };
  let products = {};
  try { products = await storeProducts(server); } catch (e) { products = {}; }
  const join = (list) => (list || []).map((p) => ({ ...p, store: products[p.id] || null })).filter((p) => p.store);
  const packs = join(server.packs);
  const subscriptions = join(server.subscriptions);
  return { enabled: packs.length > 0 || subscriptions.length > 0, kind: storeKind(), server, packs, subscriptions, products };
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

// ── Why are there no prices? ─────────────────────────────────────────────────
// Shown by tapping the "BOQ credits" or "Plans are managed…" notice, or the
// small print under the packs, five times (AppStoreCheck). Walks the same
// chain as fetchStore() and says where it stops, so a build without the
// plugin, a server without the store routes and products the store will not
// hand out can be told apart on the phone itself. Returns [{ ok, text }].
export async function diagnoseStore() {
  const out = [];
  const say = (ok, text) => out.push({ ok, text });
  const android = isAndroid();
  const Store = android ? 'Google Play' : 'Apple';
  if (!isIOS() && !android) { say(false, 'Not running in the phone app.'); return out; }
  try {
    const info = await CapApp.getInfo();
    say(true, 'App ' + info.version + ', build ' + info.build);
  } catch (e) { /* version unknown */ }

  if (!hasPlugin('NativePurchases')) {
    say(false, android
      ? 'This build has no Google Play billing, so it cannot sell anything. Build the app again from the latest main (GitHub → Actions → Android app → Run workflow) and upload it to Play Console.'
      : 'This build has no App Store plugin, so it cannot sell anything. It was built from a copy of the project without it: in Terminal, cd ~/aiqs-portal, git pull, npm ci, npm run ios:sync, npx cap open ios, then Play.');
    return out;
  }
  say(true, android ? 'Google Play billing is in this build' : 'App Store plugin is in this build');

  let server;
  try { server = await apiFetch(api() + '/products'); } catch (e) {
    if (e && e.status === 404) say(false, 'The server has no ' + (android ? 'Google Play' : 'App Store') + ' update yet (404). Deploy the latest main on Render.');
    else say(false, 'The server did not answer: ' + ((e && e.message) || 'no connection') + '.');
    return out;
  }
  if (!server || server.enabled === false) {
    say(false, android ? 'Google Play sales are switched off on the server (GOOGLE_PLAY_ENABLED is 0 on Render).' : 'App Store sales are switched off on the server (APPLE_IAP_ENABLED is 0 on Render).');
    return out;
  }
  const ids = [...(server.packs || []), ...(server.subscriptions || [])].map((p) => p.id);
  say(true, 'Server ready, asking ' + Store + ' for ' + ids.length + ' products');

  let products = [];
  try {
    const found = await storeProducts(server);
    products = ids.filter((id) => found[id]).map((id) => ({ ...found[id], identifier: id }));
  } catch (e) {
    say(false, Store + ' answered with an error: ' + (errText(e) || 'unknown') + '.');
    return out;
  }
  // uk.co.theaiqs.portal.max.monthly → max.monthly
  const short = (id) => { const m = /\.(boq\d+|max\w*\.\w+)$/.exec(id); return m ? m[1] : id; };
  const missing = ids.filter((id) => !products.some((p) => p.identifier === id));
  if (products.length) say(true, Store + ' has: ' + products.map((p) => short(p.identifier) + ' ' + (p.priceString || '')).join(', '));
  if (!products.length) {
    say(false, android
      ? 'Google Play returned none of the ' + ids.length + ' products. In Play Console check: the app has been uploaded to a testing track at least once; each product is Active (Monetize → Products); the product IDs match exactly; this phone\'s Google account is a tester. New products can take a few hours to appear.'
      : 'Apple returned none of the ' + ids.length + ' products. In App Store Connect check: Business → Paid Apps Agreement says Active; each product says Ready to Submit (not Missing Metadata); the product IDs match exactly. New products can take an hour to appear.');
  } else if (missing.length) {
    say(false, Store + ' is missing: ' + missing.map(short).join(', ') + '. ' + (android
      ? 'Create them in Play Console with exactly these IDs (subscriptions with a base plan called monthly or yearly), and activate them.'
      : 'Create them in App Store Connect with exactly these IDs, or finish their price and localization.'));
  } else {
    say(true, 'All ' + ids.length + ' products found. Prices show next time the screen opens.');
    storePromise = null;
  }

  // Which store country the phone buys from, and the currency quoted in.
  let country = '';
  try { const sf = await NativePurchases.getStorefront(); country = (sf && sf.countryCode) || ''; } catch (e) { /* plugin too old to say */ }
  const currency = (products.find((p) => p.currencyCode) || {}).currencyCode || '';
  if (country || currency) say(true, (android ? 'Google Play' : 'App Store') + ' country ' + (country || 'not known') + (currency ? ', prices quoted in ' + currency : ''));
  if (!android && currency === 'USD' && country && country !== 'USA') {
    say(true, 'Test builds (TestFlight) often quote US dollars whatever the country. Apple\'s payment sheet and the App Store version charge in the phone\'s own currency.');
  }

  // Purchases the store has made that the server has not confirmed yet:
  // send each one now and show the server's answer.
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

// ── Sending a purchase to the server ─────────────────────────────────────────
// Apple: finish (take it out of StoreKit's queue) once the server has
// answered for good — applied, or refused for a reason that will never
// change. A network failure, a server error or being signed out leaves it for
// next time.
function settled(err) {
  if (!err) return true;
  if (!err.status) return false; // no signal
  if (err.status === 401 || err.status >= 500) return false;
  return true;
}

const isPackId = (id) => /\.boq\d+$/.test(String(id || ''));

async function deliverToGoogle(tx) {
  const token = tx && (tx.purchaseToken || tx.transactionId);
  if (!token || !tx.productIdentifier) throw new Error('Google Play did not return the purchase. If you were charged, open the app again and it will be added.');
  const result = await apiFetch('/google/purchase', { method: 'POST', body: JSON.stringify({ productId: tx.productIdentifier, purchaseToken: token }) });
  // Applied (or already applied): tell Google, so it is not refunded and a
  // pack can be bought again. The server has usually done it already.
  if (result && result.state !== 'pending' && result.state !== 'cancelled') {
    try {
      if (isPackId(tx.productIdentifier)) await NativePurchases.consumePurchase({ purchaseToken: token });
      else await NativePurchases.acknowledgePurchase({ purchaseToken: token });
    } catch (e) { /* done by the server, or next launch */ }
  }
  return result;
}

async function deliver(tx) {
  if (google()) return deliverToGoogle(tx);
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
// The store answers "cancelled" for a real Cancel, and on iPhone also when
// signing in to the App Store (typing the Apple ID password) breaks into the
// purchase, which TestFlight builds do often. Say so either way, so a tap
// never ends in silence.
export const NOT_BOUGHT = 'No purchase made, so you have not been charged. If you had just typed your Apple ID password, tap the price again to finish.';
const NOT_BOUGHT_GOOGLE = 'No purchase made, so you have not been charged.';

// A purchase the store called cancelled (or already owned) can still have
// gone through: hand the server one for this product if the store holds it.
// Null when there is none.
async function pickUpLate(productId) {
  const find = async () => {
    if (google()) {
      const res = await NativePurchases.getPurchases({ productType: isPackId(productId) ? 'inapp' : 'subs' });
      return ((res && res.purchases) || []).find((t) => t && t.productIdentifier === productId && (t.purchaseToken || t.transactionId)
        && String(t.purchaseState || '1') === '1');
    }
    const res = await NativePurchases.getUnfinishedTransactions();
    return ((res && res.transactions) || []).find((t) => t && t.productIdentifier === productId && t.jwsRepresentation);
  };
  let tx;
  try {
    tx = await find();
    // StoreKit can take a moment to settle a purchase the sign-in interrupted.
    if (!tx && !google()) { await new Promise((r) => setTimeout(r, 2000)); tx = await find(); }
  } catch (e) { return null; }
  if (!tx) return null;
  const out = await deliver(tx);
  storePromise = null;
  // Already added (the transactionUpdated listener got there first): it says so.
  return out && out.state === 'already' ? { cancelled: true, message: '' } : out;
}

// What to pass Google for this product: its type, base plan and offer, and —
// when the account already has another Google Play MAX subscription — the one
// it replaces, so the builder never pays for two.
function googlePurchaseOptions(store, productId) {
  const pack = (store.packs || []).find((p) => p.id === productId);
  if (pack) return { productType: 'inapp', isConsumable: false };
  const sub = (store.subscriptions || []).find((p) => p.id === productId);
  if (!sub) return { productType: 'subs' };
  const opts = { productType: 'subs', planIdentifier: sub.store.basePlan || sub.base_plan };
  if (sub.store.offerToken) opts.offerToken = sub.store.offerToken;
  const cur = store.server && store.server.current && store.server.current.google;
  if (cur && cur.purchase_token && cur.product_id && cur.product_id !== productId) {
    opts.oldPurchaseToken = cur.purchase_token;
    opts.oldProductIdentifier = cur.product_id;
    opts.replacementMode = 'WITH_TIME_PRORATION';
  }
  return opts;
}

// Resolves to the server's reply ({ state, credits, current, … }), or
// { cancelled: true, message } / { pending: true }. Throws with a message to show.
export async function buy(productId) {
  const store = await loadStore();
  const token = store && store.server && store.server.app_account_token;
  let tx;
  try {
    tx = await NativePurchases.purchaseProduct({
      productIdentifier: productId, quantity: 1,
      ...(token ? { appAccountToken: token } : {}),
      ...(google() ? { ...googlePurchaseOptions(store, productId), autoAcknowledgePurchases: false } : {}),
    });
  } catch (e) {
    const msg = errText(e);
    const code = errCode(e);
    if (/cancel/i.test(msg) || code === 'USER_CANCELED') {
      return (await pickUpLate(productId)) || { cancelled: true, message: google() ? NOT_BOUGHT_GOOGLE : NOT_BOUGHT };
    }
    if (/pending/i.test(msg) || code === 'PURCHASE_PENDING') return { pending: true };
    if (code === 'ITEM_ALREADY_OWNED') {
      const owned = await pickUpLate(productId);
      if (owned) return owned;
      throw new Error('Google Play says this is already bought. Open the app again in a minute and it will be added to your account.');
    }
    throw new Error(msg && !/unknown error|purchase is not purchased/i.test(msg) ? msg : (google() ? 'Google Play' : 'The App Store') + ' could not complete the purchase. You have not been charged.');
  }
  // Google's purchase states: 1 purchased, 2 pending (paid later, e.g. cash).
  if (google() && tx && String(tx.purchaseState) === '2') return { pending: true };
  const out = await deliver(tx);
  storePromise = null;
  if (out && out.state === 'pending') return { pending: true };
  return out;
}

// ── Anything the store still holds: on launch, and as it arrives ────────────
// (an Ask to Buy approved later, a pending Google payment that cleared, a
// purchase whose reply never arrived, a renewal while the app was open).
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
    } catch (e) { /* plugin unavailable or the store busy */ }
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
// Restore brings back a MAX subscription bought with this Apple ID or Google
// account (a new phone, a reinstall). Packs are spent once and are not restored.
export async function restore() {
  if (google()) {
    const res = await NativePurchases.getPurchases({ productType: 'subs' });
    const list = ((res && res.purchases) || [])
      .map((p) => ({ productId: p.productIdentifier, purchaseToken: p.purchaseToken || p.transactionId }))
      .filter((p) => p.productId && p.purchaseToken);
    const out = await apiFetch('/google/restore', { method: 'POST', body: JSON.stringify({ purchases: list }) });
    storePromise = null;
    return out;
  }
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
// The store's subscription period ({ numberOfUnits, unit: 0 day … 3 year,
// unitString }) → "month", "year", "3 days".
const UNITS = ['day', 'week', 'month', 'year'];
export function periodText(period) {
  if (!period) return '';
  const n = Number(period.numberOfUnits) || 1;
  const unit = UNITS.includes(period.unitString) ? period.unitString : UNITS[Number(period.unit)];
  if (!unit) return '';
  return n === 1 ? unit : n + ' ' + unit + 's';
}

// The free trial this Apple ID or Google account can have on a subscription:
// "7 days", "1 month" — or '' when there is none or it has been used.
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
