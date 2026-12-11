// Where is the portal running? The same React bundle ships three ways:
//
//   • the website (aiqs-portal.onrender.com) — plain browser, same-origin API
//   • the iOS app — the bundle is packaged inside the app and served from
//     capacitor://localhost by Capacitor, talking to the live API over HTTPS
//   • the Android app — the same, served from https://localhost
//
// Everything that has to behave differently inside the app asks here, so the
// checks read the same everywhere and are trivial to grep for.
import { Capacitor } from '@capacitor/core';

export function isNative() {
  try { return Capacitor.isNativePlatform(); } catch (e) { return false; }
}

export function platform() {
  try { return Capacitor.getPlatform(); } catch (e) { return 'web'; }
}

export const isIOS = () => platform() === 'ios';
export const isAndroid = () => platform() === 'android';

// True when a Capacitor plugin is actually available on this platform. On the
// web most of them are not, and calling one throws.
export function hasPlugin(name) {
  try { return Capacitor.isPluginAvailable(name); } catch (e) { return false; }
}

// True when the native side of a plugin has a given method. A newer web
// bundle reaches phones still on an older build of the app (liveUpdate.js),
// so a method added in a later build has to be checked for before it is
// offered. Capacitor lists each plugin's methods in PluginHeaders.
export function pluginHasMethod(name, method) {
  try {
    const headers = (window.Capacitor && window.Capacitor.PluginHeaders) || [];
    const plugin = headers.find((h) => h && h.name === name);
    return !!(plugin && Array.isArray(plugin.methods) && plugin.methods.some((m) => m && m.name === method));
  } catch (e) { return false; }
}
