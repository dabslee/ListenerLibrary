// Session state for the SPA. On load it asks /api/session/ (which also sets
// the CSRF cookie); any 401 from the API flips the app back to logged-out.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { onUnauthorized } from '../api/client';
import * as endpoints from '../api/endpoints';
import type { User } from '../api/types';
import { flushLook, forgetLook, lookVersion, syncLook } from '../lib/look';
import { forgetPlayerText } from '../player/playerText';
import { forgetBookNotes } from '../reader/notes';
import { setDownloadsViewer, useOnlineStatus } from '../offline';

interface AuthState {
  /** undefined while the first session probe is in flight */
  user: User | null | undefined;
  /** true when the session probe failed for network reasons (offline) */
  offline: boolean;
  /** Why nobody is signed in anymore; null before anyone was. */
  ended: 'logout' | 'expired' | null;
  login(username: string, password: string): Promise<void>;
  register(username: string, password1: string, password2: string): Promise<void>;
  logout(): Promise<void>;
  refresh(): Promise<void>;
  /** After the user changed something about themselves (their picture). */
  updateUser(user: User): void;
}

const AuthContext = createContext<AuthState | null>(null);

const CACHED_USER_KEY = 'll-user';
/** Set while the server doesn't know yet that the user logged out here. */
const LOGOUT_KEY = 'll-logout';
const LOOK_REFRESH_MS = 60_000;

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

function readPendingLogout(): boolean {
  try {
    return localStorage.getItem(LOGOUT_KEY) !== null;
  } catch {
    return false;
  }
}

function writePendingLogout(pending: boolean) {
  try {
    if (pending) localStorage.setItem(LOGOUT_KEY, '1');
    else localStorage.removeItem(LOGOUT_KEY);
  } catch {
    /* ignore */
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [offline, setOffline] = useState(false);
  const [ended, setEnded] = useState<AuthState['ended']>(null);
  const signedIn = useRef(false);
  const latest = useRef(user);
  useEffect(() => {
    signedIn.current = !!user;
    latest.current = user;
  }, [user]);

  /** Counts the changes, to tell whether an answer is from before one. */
  const changes = useRef(0);
  const applyUser = useCallback((u: User | null) => {
    changes.current++;
    setUser(u);
    writeCachedUser(u);
  }, []);
  /** Who the server says is signed in; `since` as for syncLook. */
  const applySession = useCallback(
    (u: User | null, since: number) => {
      syncLook(u, since);
      applyUser(u);
    },
    [applyUser],
  );

  const refresh = useCallback(async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SESSION_PROBE_TIMEOUT_MS);
    const since = lookVersion();
    try {
      let s = await endpoints.getSession({ signal: controller.signal });
      if (readPendingLogout()) {
        // Logged out while the server couldn't be reached: its session is
        // still open, and must not log the user back in.
        if (s.authenticated) {
          await endpoints.logout({ signal: controller.signal });
          s = await endpoints.getSession({ signal: controller.signal });
        }
        writePendingLogout(false);
      }
      setOffline(false);
      applySession(s.authenticated ? s.user : null, since);
    } catch {
      // Network failure or no answer in time (offline PWA launch): keep the
      // last known user so downloads and locally-saved playback still work.
      setOffline(true);
      if (!signedIn.current && !readCachedUser()) syncLook(null, since);
      setUser((current) => (current === undefined ? readCachedUser() : current));
    } finally {
      clearTimeout(timer);
    }
  }, [applySession]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // A failed probe is retried when the browser reports it is back online or
  // the user returns to the app, so an app started offline picks up the real session state.
  useEffect(() => {
    if (!offline) return;
    const retry = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    window.addEventListener('online', retry);
    document.addEventListener('visibilitychange', retry);
    return () => {
      window.removeEventListener('online', retry);
      document.removeEventListener('visibilitychange', retry);
    };
  }, [offline, refresh]);

  useEffect(
    () =>
      onUnauthorized(() => {
        if (signedIn.current) setEnded('expired');
        setOffline(false);
        applySession(null, lookVersion());
      }),
    [applySession],
  );

  useEffect(() => {
    if (user !== undefined) setDownloadsViewer(user?.id ?? null);
  }, [user]);

  // Signing in or out in one tab does it in all of them: they share a session.
  const userId = user?.id;
  useEffect(() => {
    if (user === undefined) return;
    const onStorage = (e: StorageEvent) => {
      if (e.key !== CACHED_USER_KEY) return;
      const cached = readCachedUser();
      if (cached?.id !== userId) void refresh();
      else if (cached) {
        // Changed in the other tab's settings.
        changes.current++;
        setUser(cached);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [user, userId, refresh]);

  // An app left open picks up a look or privacy settings changed on another
  // device when the user comes back to it.
  useEffect(() => {
    if (userId === undefined) return;
    let last = Date.now();
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < LOOK_REFRESH_MS) return;
      last = Date.now();
      const since = lookVersion();
      const before = changes.current;
      endpoints
        .getSession()
        .then((s) => {
          if (s.user?.id !== userId) {
            applySession(s.user, since);
            return;
          }
          syncLook(s.user, since);
          const known = latest.current;
          const changed = known && s.user && (s.user.share_listening !== known.share_listening || s.user.share_progress !== known.share_progress);
          if (changed && before === changes.current) applyUser(s.user);
        })
        .catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [userId, applySession, applyUser]);

  const value = useMemo<AuthState>(
    () => ({
      user,
      offline,
      ended,
      refresh,
      updateUser: applyUser,
      async login(username, password) {
        const r = await endpoints.login(username, password);
        writePendingLogout(false);
        setOffline(false);
        applySession(r.user, lookVersion());
      },
      async register(username, p1, p2) {
        const r = await endpoints.register(username, p1, p2);
        writePendingLogout(false);
        setOffline(false);
        applySession(r.user, lookVersion());
      },
      async logout() {
        await flushLook();
        writePendingLogout(true);
        try {
          await endpoints.logout();
          writePendingLogout(false);
        } catch (err) {
          setOffline(true); // retried like a failed probe
          throw err;
        } finally {
          forgetLook();
          forgetPlayerText();
          forgetBookNotes();
          setEnded('logout');
          applyUser(null);
          // Re-fetch a fresh CSRF cookie for the next login.
          void endpoints.getSession().catch(() => {});
        }
      },
    }),
    [user, offline, ended, refresh, applyUser, applySession],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

/** Logged out, and the server can't be reached to log in. */
export function useCannotLogIn(): boolean {
  const { user, offline } = useAuth();
  const online = useOnlineStatus();
  return user === null && (offline || !online);
}
