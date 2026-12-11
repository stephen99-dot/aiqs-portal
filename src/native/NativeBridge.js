// Glue between the React app and the native shell. Renders nothing.
//
// Mounted once, inside the router, by App.js. On the web every effect is a
// no-op. Inside the iOS app it:
//
//   • marks <html> with .native-app / .native-ios so CSS can tell
//   • routes universal links (https://portal/…) and cold-start URLs into the
//     React router — magic links, team invites, quote/invoice/variation pages
//   • keeps the status bar text readable in both themes
//   • hides the launch splash once the session check has finished, so the
//     user never sees a white flash or a half-rendered login page
//   • refreshes the account when the app returns to the foreground (credits
//     bought on the website, admin changes)
//   • scrolls the focused field into view when the keyboard opens
//   • opens outside links in an in-app Safari sheet instead of leaving the app
//   • keeps the app's screens in step with the website (liveUpdate.js)
//   • registers for push notifications once signed in, and opens the project
//     a tapped notification is about (push.js)
//   • once signed in, hands the server any App Store / Google Play purchase it has not
//     seen yet — one whose reply never arrived, an Ask to Buy approved
//     later — and listens for more while the app is open (iap.js)
//   • sends LiDAR scans kept on the phone for want of signal: once signed in,
//     when the app comes back to the front and when the phone is back online
//     (pendingScans.js)
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { App as CapApp } from '@capacitor/app';
import { StatusBar, Style } from '@capacitor/status-bar';
import { SplashScreen } from '@capacitor/splash-screen';
import { Keyboard } from '@capacitor/keyboard';
import { isNative, platform } from './platform';
import { openExternal, isExternalHref, opensAnotherApp } from './openExternal';
import { confirmReady, checkForNewBundle } from './liveUpdate';
import { listenForPush, enablePushForUser } from './push';
import { iapAvailable, storeKind, syncUnfinished, listenForTransactions } from './iap';
import { pendingScans, flushPendingScans } from './pendingScans';
import { announceCreditsChanged } from '../utils/creditsEvents';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../ui';

// Turn an incoming URL into a router path. Universal links carry the portal's
// own path (https://host/magic?token=…); a custom scheme (aiqs://magic?token=…)
// carries it as host + path. Anything we can't read is ignored.
export function routeForIncomingUrl(raw) {
  try {
    const u = new URL(raw);
    let path;
    if (/^https?:$/.test(u.protocol)) path = u.pathname;
    else path = '/' + (u.host || '') + (u.pathname === '/' ? '' : u.pathname);
    path = path.replace(/\/{2,}/g, '/');
    if (!path || path === '/' || path.startsWith('/api')) return null;
    return path + u.search + u.hash;
  } catch (e) {
    return null;
  }
}

export default function NativeBridge() {
  const navigate = useNavigate();
  const { isDark } = useTheme();
  const { loading, user, refreshUser } = useAuth();
  const toast = useToast();
  const latest = useRef({ user, refreshUser, toast });
  latest.current = { user, refreshUser, toast };

  // Mark the document so CSS can behave like an app.
  useEffect(() => {
    if (!isNative()) return undefined;
    const root = document.documentElement;
    const classes = ['native-app', 'native-' + platform()];
    root.classList.add(...classes);
    return () => root.classList.remove(...classes);
  }, []);

  // This bundle started. Said first, before anything that could fail: a
  // freshly applied web bundle is rolled back if the shell never hears it.
  useEffect(() => { confirmReady(); }, []);

  // Deep links — while running, and the one the app was launched with.
  useEffect(() => {
    if (!isNative()) return undefined;
    let handle;
    const go = (url, replace) => {
      const to = routeForIncomingUrl(url);
      if (to) navigate(to, { replace });
    };
    CapApp.addListener('appUrlOpen', ({ url }) => go(url, false)).then((h) => { handle = h; });
    CapApp.getLaunchUrl().then((r) => { if (r && r.url) go(r.url, true); }).catch(() => {});
    return () => { if (handle) handle.remove(); };
  }, [navigate]);

  // Android's back button / back gesture: go back a page, and at the first
  // page send the app to the background (not kill it), as Android users expect.
  useEffect(() => {
    if (platform() !== 'android') return undefined;
    let handle;
    CapApp.addListener('backButton', ({ canGoBack }) => {
      if (canGoBack) window.history.back();
      else CapApp.minimizeApp().catch(() => {});
    }).then((h) => { handle = h; });
    return () => { if (handle) handle.remove(); };
  }, []);

  // Status bar text colour follows the theme (the bar itself is transparent
  // over our own header, see capacitor.config.json).
  useEffect(() => {
    if (!isNative()) return;
    StatusBar.setStyle({ style: isDark ? Style.Dark : Style.Light }).catch(() => {});
  }, [isDark]);

  // Splash stays up until we know whether there is a session.
  useEffect(() => {
    if (!isNative() || loading) return;
    SplashScreen.hide({ fadeOutDuration: 180 }).catch(() => {});
    // Once the app is up, see whether the portal has newer screens. Fetched
    // in the background and used from the next reopen.
    const t = setTimeout(() => { checkForNewBundle({ force: true }); }, 4000);
    return () => clearTimeout(t);
  }, [loading]);

  // Push: listen for the device token and for taps, for the app's lifetime.
  useEffect(() => listenForPush({ onOpen: (path) => navigate(path) }), [navigate]);

  // Ask for notification permission once someone is signed in — not on the
  // login screen, where the prompt would mean nothing yet.
  const userId = user && user.id;
  useEffect(() => {
    if (!isNative() || !userId) return undefined;
    const t = setTimeout(() => { enablePushForUser(); }, 1500);
    return () => clearTimeout(t);
  }, [userId]);

  // Store purchases the phone still holds, and any that arrive while the
  // app is open. Only signed in: the server needs to know whose they are.
  useEffect(() => {
    if (!userId || !iapAvailable()) return undefined;
    const applied = (results) => {
      const list = Array.isArray(results) ? results : [results];
      if (!list.some((r) => r && (r.state === 'granted' || r.state === 'started' || r.state === 'renewed'))) return;
      announceCreditsChanged({});
      latest.current.refreshUser();
      // A purchase Apple confirmed after the buy screen had moved on (a
      // sign-in broke into it, an Ask to Buy approved, no signal at the
      // time): say it went through. Renewals stay quiet.
      const credits = list.reduce((n, r) => n + (r && r.state === 'granted' ? Number(r.credits) || 0 : 0), 0);
      const store = storeKind() === 'google' ? 'Google Play' : 'App Store';
      if (credits) latest.current.toast.success('Your ' + store + ' purchase went through: ' + credits + ' BOQ credit' + (credits === 1 ? '' : 's') + ' added.');
      else if (list.some((r) => r && r.state === 'started')) latest.current.toast.success('Your ' + store + ' purchase went through: your plan is on.');
    };
    const stop = listenForTransactions(applied);
    const t = setTimeout(() => { syncUnfinished().then(applied).catch(() => {}); }, 2500);
    return () => { clearTimeout(t); stop(); };
  }, [userId]);

  // Scans waiting on the phone go up as soon as they can. The page the
  // builder is on hears about it too (onPendingScans) and reloads its room.
  useEffect(() => {
    if (!userId) return undefined;
    // Several triggers can share one send (it runs one at a time), so each
    // result is told once; the room open on screen tells its own.
    let told = null;
    const go = () => {
      if (!pendingScans().length) return;
      flushPendingScans().then((r) => {
        if (r === told) return;
        told = r;
        const n = r.sent.filter((x) => !window.location.pathname.includes('/rooms/' + x.roomId)).length;
        if (n) latest.current.toast.success(n === 1 ? 'The scan kept on your phone has gone up.' : n + ' scans kept on your phone have gone up.');
        const failed = r.failed.filter((x) => !x.roomId || !window.location.pathname.includes('/rooms/' + x.roomId));
        if (failed.length) latest.current.toast.error('A scan kept on your phone could not be saved: ' + failed[0].error);
      }).catch(() => {});
    };
    const t = setTimeout(go, 3000);
    window.addEventListener('online', go);
    let handle;
    if (isNative()) CapApp.addListener('appStateChange', ({ isActive }) => { if (isActive) setTimeout(go, 1500); }).then((h) => { handle = h; });
    return () => { clearTimeout(t); window.removeEventListener('online', go); if (handle) handle.remove(); };
  }, [userId]);

  // Foreground → refresh the account.
  useEffect(() => {
    if (!isNative()) return undefined;
    let handle;
    CapApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive && latest.current.user) latest.current.refreshUser();
      if (isActive) checkForNewBundle();
    }).then((h) => { handle = h; });
    return () => { if (handle) handle.remove(); };
  }, []);

  // Keyboard: the webview resizes natively (Keyboard.resize = native), so the
  // layout already fits; this just makes sure the field being typed in is on
  // screen rather than under the keyboard's top edge.
  useEffect(() => {
    if (!isNative()) return undefined;
    let handle;
    Keyboard.addListener('keyboardDidShow', () => {
      const el = document.activeElement;
      if (el && typeof el.scrollIntoView === 'function' && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) {
        setTimeout(() => el.scrollIntoView({ block: 'center', behavior: 'smooth' }), 60);
      }
    }).then((h) => { handle = h; });
    return () => { if (handle) handle.remove(); };
  }, []);

  // Outside links open in an in-app browser sheet. Links meant for another
  // app (WhatsApp, Mail, Phone) keep their default so iOS hands them over.
  useEffect(() => {
    if (!isNative()) return undefined;
    const onClick = (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey) return;
      const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!a) return;
      const href = a.getAttribute('href') || '';
      if (!href || href.startsWith('#') || a.hasAttribute('download')) return;
      if (opensAnotherApp(a.href)) return;
      if (!isExternalHref(a.href)) return;
      e.preventDefault();
      openExternal(a.href);
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);

  return null;
}
