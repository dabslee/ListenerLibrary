// Session state for the SPA. On load it asks /api/session/ (which also sets
// the CSRF cookie); any 401 from the API flips the app back to logged-out.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { onUnauthorized } from '../api/client';
import * as endpoints from '../api/endpoints';
import type { User } from '../api/types';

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
    try {
      const s = await endpoints.getSession();
      setOffline(false);
      applyUser(s.authenticated ? s.user : null);
    } catch {
      // Network failure (offline PWA launch): keep the last known user so
      // downloads and locally-saved playback still work.
      setOffline(true);
      setUser(readCachedUser());
    }
  }, [applyUser]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => onUnauthorized(() => applyUser(null)), [applyUser]);

  const value = useMemo<AuthState>(
    () => ({
      user,
      offline,
      refresh,
      async login(username, password) {
        const r = await endpoints.login(username, password);
        applyUser(r.user);
      },
      async register(username, p1, p2) {
        const r = await endpoints.register(username, p1, p2);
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
