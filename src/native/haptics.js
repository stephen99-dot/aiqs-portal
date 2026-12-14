// A little physical feedback on the phone. Every call is a no-op on the web
// and swallows errors, so pages can sprinkle these without guards.
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { isNative } from './platform';

async function run(fn) {
  if (!isNative()) return;
  try { await fn(); } catch (e) { /* no haptic engine — fine */ }
}

export const tapLight = () => run(() => Haptics.impact({ style: ImpactStyle.Light }));
export const tapMedium = () => run(() => Haptics.impact({ style: ImpactStyle.Medium }));
export const notifySuccess = () => run(() => Haptics.notification({ type: NotificationType.Success }));
export const notifyWarning = () => run(() => Haptics.notification({ type: NotificationType.Warning }));
export const notifyError = () => run(() => Haptics.notification({ type: NotificationType.Error }));

// The selection tick only fires between selectionStart and selectionEnd, on
// iOS and Android alike (a bare selectionChanged does nothing), so the first
// tick opens a selection and leaves it open for the next.
let selecting = false;
async function selectionTick() {
  if (!selecting) { selecting = true; await Haptics.selectionStart(); }
  await Haptics.selectionChanged();
}
export const selectionChanged = () => run(selectionTick);
// The faintest tick: one every couple of letters as a line types itself out.
export const typeTick = () => run(selectionTick);
