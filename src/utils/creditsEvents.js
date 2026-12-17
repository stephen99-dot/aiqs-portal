// "The BOQ balance just changed" — said by the App Store purchase card after
// a pack lands, and by AuthContext when a re-read of the account finds the
// plan changed (the office switched MAX on, added credits); heard by any page
// showing the balance or the packages so it re-reads them without a reload.
import { useEffect, useRef } from 'react';

export const CREDITS_CHANGED = 'aiqs:credits-changed';

export function announceCreditsChanged(detail) {
  try { window.dispatchEvent(new CustomEvent(CREDITS_CHANGED, { detail })); } catch (e) { /* old browsers */ }
}

export function useCreditsChanged(callback) {
  const cb = useRef(callback);
  cb.current = callback;
  useEffect(() => {
    const on = (e) => { if (cb.current) cb.current(e.detail); };
    window.addEventListener(CREDITS_CHANGED, on);
    return () => window.removeEventListener(CREDITS_CHANGED, on);
  }, []);
}
