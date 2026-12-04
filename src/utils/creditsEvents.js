// "The BOQ balance just changed" — said by the App Store purchase card after
// a pack lands, heard by any page showing the balance so it re-reads it
// without a reload.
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
