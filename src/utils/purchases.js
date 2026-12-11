// Can this build sell something, and how?
//
//   'stripe'  the website: Stripe Payment Links and Checkout
//   'apple'   the iOS app, from the build that carries StoreKit: Apple's
//             in-app purchase (src/native/iap.js, server/appleIap.js)
//   'google'  the Android app, from the build that carries Google Play
//             Billing (src/native/iap.js, server/googlePlay.js)
//   'none'    an app build without the purchases plugin (older builds
//             reached by a live update): no buy buttons, the neutral notice
//
// App Store Review Guideline 3.1.1 and Google Play's payments policy do not
// allow an app to send people to Stripe for something that is used inside
// the app, so inside the app it is the phone's store or nothing — never a
// Stripe link. REACT_APP_NATIVE_PURCHASES=1 brings
// the Stripe buttons back in the app for an internal TestFlight build only
// (see docs/IOS_APP.md, "Payments").
import { isNative } from '../native/platform';
import { storeKind } from '../native/iap';

export const NATIVE_PURCHASES_ENABLED = process.env.REACT_APP_NATIVE_PURCHASES === '1';

// Stripe buy buttons and prices may be shown.
export function canShowPurchases() {
  return !isNative() || NATIVE_PURCHASES_ENABLED;
}

export function purchaseChannel() {
  if (canShowPurchases()) return 'stripe';
  const store = storeKind();
  if (store) return store;
  return 'none';
}

// Anything at all can be bought here (Stripe, Apple or Google Play).
export function canBuy() {
  return purchaseChannel() !== 'none';
}
