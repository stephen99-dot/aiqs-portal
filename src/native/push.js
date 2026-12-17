// Push notifications in the phone apps (iOS and Android): "your job is ready" on the lock screen.
//
// After sign-in the app asks iOS for permission (once — iOS never shows the
// prompt twice), registers with Apple, and gives the device token to the
// portal (POST /api/push/register). The server sends alongside the emails it
// already sends (server/pushNotifications.js). Tapping a notification opens
// the project it is about.
//
// On the web, and in an app build without the plugin, everything here is a
// no-op.
import { PushNotifications } from '@capacitor/push-notifications';
import { isNative, hasPlugin, platform } from './platform';
import { apiFetch } from '../utils/api';

const PLUGIN = 'PushNotifications';
const TOKEN_KEY = 'aiqs_push_token';

export const pushAvailable = () => isNative() && hasPlugin(PLUGIN);

const storedToken = () => { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } };
const storeToken = (t) => { try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch (e) { /* ignore */ } };

async function sendTokenToServer(token) {
  if (!token) return;
  storeToken(token);
  try {
    await apiFetch('/push/register', { method: 'POST', body: JSON.stringify({ token, platform: platform() }) });
  } catch (e) { /* retried on the next launch */ }
}

/**
 * Start listening. Call once; returns a cleanup function.
 *   onOpen(path)  a notification was tapped — navigate there
 */
export function listenForPush({ onOpen } = {}) {
  if (!pushAvailable()) return () => {};
  // Android posts notifications to a named channel, which the user can mute
  // or tune in system settings. The server sends to this one ("jobs").
  if (platform() === 'android') {
    PushNotifications.createChannel({
      id: 'jobs', name: 'Job updates', description: 'When your priced documents are ready or updated',
      importance: 4, visibility: 1,
    }).catch(() => {});
    // Only used for people who said yes to news and offers (server/promoPush.js).
    PushNotifications.createChannel({
      id: 'news', name: 'News and offers', description: 'Now and then: new features and offers from AI QS',
      importance: 3, visibility: 1,
    }).catch(() => {});
  }
  const handles = [];
  const keep = (p) => p.then((h) => handles.push(h)).catch(() => {});
  keep(PushNotifications.addListener('registration', ({ value }) => { sendTokenToServer(value); }));
  keep(PushNotifications.addListener('registrationError', () => {}));
  keep(PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
    const data = (action && action.notification && action.notification.data) || {};
    const path = typeof data.path === 'string' ? data.path : '';
    // Only ever an in-app path; anything else is ignored.
    if (onOpen && /^\/[^/]/.test(path)) onOpen(path);
  }));
  return () => { handles.forEach((h) => { try { h.remove(); } catch (e) { /* ignore */ } }); };
}

/**
 * For a signed-in user: ask permission if it has never been asked, then
 * register. If the user said no, this does nothing — they can turn
 * notifications on later in iOS Settings and it takes effect on next launch.
 */
export async function enablePushForUser() {
  if (!pushAvailable()) return;
  try {
    let perm = await PushNotifications.checkPermissions();
    if (perm.receive === 'prompt' || perm.receive === 'prompt-with-rationale') {
      perm = await PushNotifications.requestPermissions();
    }
    if (perm.receive !== 'granted') return;
    await PushNotifications.register(); // → 'registration' listener above
    // iOS does not always re-fire 'registration'; make sure the server has
    // the token for whoever is signed in now.
    if (storedToken()) sendTokenToServer(storedToken());
  } catch (e) { /* not available on this device (e.g. simulator) */ }
}

/**
 * On sign-out, BEFORE the session token is cleared: stop this phone getting
 * the account's notifications.
 */
export async function disablePushForUser() {
  if (!pushAvailable()) return;
  const token = storedToken();
  if (!token) return;
  try {
    await apiFetch('/push/unregister', { method: 'POST', body: JSON.stringify({ token }) });
  } catch (e) { /* the server also moves the token when the next user signs in */ }
}

/** "Send test notification" in the menu → the server's plain-English result. */
export async function sendTestPush() {
  try {
    const r = await apiFetch('/push/test', { method: 'POST' });
    return (r && r.message) || 'Sent.';
  } catch (e) {
    return 'Could not send a test notification: ' + (e.message || 'unknown error');
  }
}

/**
 * Is the phone letting AI QS show notifications at all? → 'granted' |
 * 'denied' | 'prompt' (never asked) | 'unavailable' (web, simulator).
 */
export async function notificationPermission() {
  if (!pushAvailable()) return 'unavailable';
  try {
    const perm = await PushNotifications.checkPermissions();
    return perm.receive === 'granted' ? 'granted' : perm.receive === 'denied' ? 'denied' : 'prompt';
  } catch (e) { return 'unavailable'; }
}

// ── News and offers (server/promoPush.js) ───────────────────────────────────
// Apple allows promotional notifications only to people who said yes in the
// app, with a way to say no again. The answer is kept per account.
export const PROMO_CHANGED = 'aiqs:promo-push-changed';

export async function getPromoConsent() {
  try { const r = await apiFetch('/push/promo'); return r ? r.consent : null; } catch (e) { return undefined; }
}

export async function setPromoConsent(consent, source) {
  const r = await apiFetch('/push/promo', { method: 'PUT', body: JSON.stringify({ consent: !!consent, source }) });
  try { window.dispatchEvent(new CustomEvent(PROMO_CHANGED, { detail: { consent: r.consent } })); } catch (e) { /* old browsers */ }
  // Saying yes is when the phone's own "Allow notifications?" makes sense.
  if (r.consent) await enablePushForUser();
  return r.consent;
}
