import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { apiFetch, getToken, setToken, clearToken } from '../utils/api';
import { setPriceViewer } from '../utils/planPrice';
import { disablePushForUser } from '../native/push';
import { announceCreditsChanged } from '../utils/creditsEvents';

const AuthContext = createContext(null);

// How often an open tab re-reads the account (/auth/me), so a plan the office
// switches on (MAX, the Visualiser, credits) shows without a reload. Only
// while the tab is on screen; coming back to the tab re-reads it at once.
const ACCOUNT_POLL_MS = 30000;
const ACCOUNT_RECHECK_MIN_MS = 5000;

// The parts of the account that decide what the portal offers: when one of
// them changes, pages that load their own plan details reload them.
function planKey(u) {
  if (!u) return '';
  return JSON.stringify([u.role, u.plan, u.maxEnabled, u.visualiserEnabled, u.maxPlan, u.boqUnlimited, u.boqBalance, u.remaining, u.atLimit]);
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  // Plan prices read the viewer's currency (see utils/planPrice.js). Set
  // during render so the first paint after sign-in already has it.
  setPriceViewer(user);

  useEffect(() => {
    const token = getToken();
    if (token) {
      apiFetch('/auth/me')
        .then(setUser)
        .catch(() => clearToken())
        .finally(() => setLoading(false));
    } else {
      setLoading(false);
    }
  }, []);

  // The latest account, for the re-reads below (they outlive renders).
  const current = useRef(user);
  current.current = user;
  const lastRead = useRef(0);

  // Re-read the account. Only a real change updates it (so an unchanged
  // re-read every 30 seconds re-renders nothing); a change to the plan also
  // tells pages showing the balance or the packages to reload theirs.
  const refreshUser = useCallback(async () => {
    lastRead.current = Date.now();
    try {
      const freshUser = await apiFetch('/auth/me');
      const before = current.current;
      // Signed out (or into another account) while the request was out.
      if (!getToken() || (before && freshUser && before.id !== freshUser.id)) return freshUser;
      if (JSON.stringify(before) !== JSON.stringify(freshUser)) {
        setUser(freshUser);
        if (before && planKey(before) !== planKey(freshUser)) announceCreditsChanged({ reason: 'account' });
      }
      return freshUser;
    } catch (err) {
      console.error('Failed to refresh user:', err);
      return null;
    }
  }, []);

  // Keep an open tab's account current: every 30 seconds while it is on
  // screen, and at once when the person comes back to it.
  const signedIn = !!(user && user.id);
  useEffect(() => {
    if (!signedIn) return undefined;
    const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
    const recheck = () => {
      if (visible() && Date.now() - lastRead.current >= ACCOUNT_RECHECK_MIN_MS) refreshUser();
    };
    const timer = setInterval(() => { if (visible()) refreshUser(); }, ACCOUNT_POLL_MS);
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
    };
  }, [signedIn, refreshUser]);

  // Sign-in answers carry a short account (no MAX, Visualiser or package
  // details), so read the full one before the first page renders: otherwise
  // a MAX customer is offered the packages until they reload.
  async function fullAccount(short) {
    lastRead.current = Date.now();
    try { return await apiFetch('/auth/me'); } catch (e) { return short; }
  }

  async function login(email, password) {
    const data = await apiFetch('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    setToken(data.token);
    const full = await fullAccount(data.user);
    setUser(full);
    // forcePasswordChange is only on the sign-in answer: the login page reads it.
    return { ...data.user, ...full };
  }

  function loginWithToken(token, userData) {
    setToken(token);
    setUser(userData);
    // Magic links, team invites and the like hand over the short account.
    refreshUser();
  }

  async function register(fields) {
    const data = await apiFetch('/auth/register', {
      method: 'POST',
      body: JSON.stringify(fields),
    });
    setToken(data.token);
    const full = await fullAccount(data.user);
    setUser(full);
    return { ...data.user, ...full };
  }

  function logout() {
    // In the app: stop this phone getting the account's notifications. Called
    // (not awaited) before the token is cleared — the request picks the token
    // up synchronously as it starts.
    disablePushForUser();
    // Nothing of this account's MAX conversation stays in the tab for the
    // next person to sign in on it.
    try {
      for (const k of Object.keys(sessionStorage)) if (k.startsWith('aiqs_max_')) sessionStorage.removeItem(k);
    } catch (e) { /* storage blocked */ }
    clearToken();
    setUser(null);
  }

  return (
    <AuthContext.Provider value={{ user, setUser, loading, login, loginWithToken, register, logout, refreshUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
