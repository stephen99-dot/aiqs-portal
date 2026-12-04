// Can this build sell something, and how?
//
//   'stripe'  the website: Stripe Payment Links and Checkout
//   'apple'   the iOS app, from the build that carries StoreKit: Apple's
//             in-app purchase (src/native/iap.js, server/appleIap.js)
//   'none'    an app build without StoreKit (older iOS builds reached by a
//             live update, Android): no buy buttons, the neutral notice
//
// App Store Review Guideline 3.1.1 does not allow an app to send people to
// Stripe for something that is used inside the app, so inside the app it is
// Apple or nothing — never a Stripe link. REACT_APP_NATIVE_PURCHASES=1 brings
// the Stripe buttons back in the app for an internal TestFlight build only
// (see docs/IOS_APP.md, "Payments").
import { isNative } from '../native/platform';
import { iapAvailable } from '../native/iap';

export const NATIVE_PURCHASES_ENABLED = process.env.REACT_APP_NATIVE_PURCHASES === '1';

// Stripe buy buttons and prices may be shown.
export function canShowPurchases() {
  return !isNative() || NATIVE_PURCHASES_ENABLED;
}

export function purchaseChannel() {
  if (canShowPurchases()) return 'stripe';
  if (iapAvailable()) return 'apple';
  return 'none';
}

// Anything at all can be bought here (Stripe or Apple).
export function canBuy() {
  return purchaseChannel() !== 'none';
}
