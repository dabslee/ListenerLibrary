// Session state for the SPA. On load it asks /api/session/ (which also sets
// the CSRF cookie); any 401 from the API flips the app back to logged-out.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { onUnauthorized } from '../api/client';
import * as endpoints from '../api/endpoints';
import type { User } from '../api/types';
import { useOnlineStatus } from '../offline';

interface AuthState {
  /** undefined while the first session probe is in flight */
  user: User | null | undefined;
  /** true when the session probe failed for network reasons (offline) */
  offline: boolean;
  login(username: string, password: string): Promise<void>;
  register(username: string, password1: string, password2: string): Promise<void>;
  logout(): Promise<void>;
  refresh(): Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

const CACHED_USER_KEY = 'll-user';

/**
 * How long the session probe may take before the app starts without it. A
 * connection that passes no traffic (captive portal, dead Wi-Fi) never
 * fails on its own. The service worker gives up on the probe after 6 s;
 * this covers pages it doesn't control (first visit, no worker support).
 */
export const SESSION_PROBE_TIMEOUT_MS = 8000;

function readCachedUser(): User | null {
  try {
    const raw = localStorage.getItem(CACHED_USER_KEY);
    return raw ? (JSON.parse(raw) as User) : null;
  } catch {
    return null;
  }
}

function writeCachedUser(user: User | null) {
  try {
    if (user) localStorage.setItem(CACHED_USER_KEY, JSON.stringify(user));
    else localStorage.removeItem(CACHED_USER_KEY);
  } catch {
    /* ignore */
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [offline, setOffline] = useState(false);

  const applyUser = useCallback((u: User | null) => {
    setUser(u);
    writeCachedUser(u);
  }, []);

  const refresh = useCallback(async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SESSION_PROBE_TIMEOUT_MS);
    try {
      const s = await endpoints.getSession({ signal: controller.signal });
      setOffline(false);
      applyUser(s.authenticated ? s.user : null);
    } catch {
      // Network failure or no answer in time (offline PWA launch): keep the
      // last known user so downloads and locally-saved playback still work.
      setOffline(true);
      setUser((current) => (current === undefined ? readCachedUser() : current));
    } finally {
      clearTimeout(timer);
    }
  }, [applyUser]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // A failed probe is retried when the browser reports it is back online,
  // so an app started offline picks up the real session state.
  useEffect(() => {
    if (!offline) return;
    const retry = () => void refresh();
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [offline, refresh]);

  useEffect(() => onUnauthorized(() => applyUser(null)), [applyUser]);

  const value = useMemo<AuthState>(
    () => ({
      user,
      offline,
      refresh,
      async login(username, password) {
        const r = await endpoints.login(username, password);
        setOffline(false);
        applyUser(r.user);
      },
      async register(username, p1, p2) {
        const r = await endpoints.register(username, p1, p2);
        setOffline(false);
        applyUser(r.user);
      },
      async logout() {
        try {
          await endpoints.logout();
        } finally {
          applyUser(null);
          // Re-fetch a fresh CSRF cookie for the next login.
          void endpoints.getSession().catch(() => {});
        }
      },
    }),
    [user, offline, refresh, applyUser],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

/**
 * Logged out (or the session expired) and offline: there is no way to log in
 * right now, but the tracks saved on this device are still playable, so the
 * Downloads page and the player stay available (the old service worker
 * served the precached Downloads page whatever the session state).
 */
export function useOfflineGuest(): boolean {
  const { user, offline } = useAuth();
  const online = useOnlineStatus();
  return user === null && (offline || !online);
}
