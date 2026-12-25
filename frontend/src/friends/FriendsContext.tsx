// The user's friends, what they are listening to and the friend requests
// waiting for an answer: for the Friends page and the number in the menus.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { getFriends } from '../api/endpoints';
import type { FriendsInfo } from '../api/types';
import { useAuth } from '../auth/AuthContext';

const PAGE_POLL_MS = 10_000;
/** Elsewhere only new requests matter. */
const POLL_MS = 60_000;

interface FriendsState {
  /** null until it was loaded. */
  info: FriendsInfo | null;
  /** The last attempt failed: `info`, if any, is from before. */
  failed: boolean;
  refresh(): Promise<void>;
}

const FriendsContext = createContext<FriendsState>({ info: null, failed: false, refresh: async () => {} });

export function FriendsProvider({ children }: { children: ReactNode }) {
  const userId = useAuth().user?.id;
  const onPage = /^\/friends\/?$/.test(useLocation().pathname);
  const [info, setInfo] = useState<FriendsInfo | null>(null);
  const [failed, setFailed] = useState(false);
  // Only the answer to the newest question counts: an older one may be from
  // before a change, or for someone who has logged out.
  const asked = useRef(0);
  const inFlight = useRef(false);

  const refresh = useCallback(async () => {
    const question = ++asked.current;
    inFlight.current = true;
    try {
      const answer = await getFriends();
      if (question !== asked.current) return;
      setInfo(answer);
      setFailed(false);
    } catch {
      if (question === asked.current) setFailed(true);
    } finally {
      if (question === asked.current) inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    if (userId === undefined) return;
    void refresh();
    return () => {
      asked.current++;
      inFlight.current = false;
      setInfo(null);
      setFailed(false);
    };
  }, [userId, refresh]);

  const opened = useRef(false);
  useEffect(() => {
    if (userId === undefined) return;
    const poll = () => {
      if (document.visibilityState === 'visible' && !inFlight.current) void refresh();
    };
    // Opening the page shows how things are now, not up to a minute ago.
    if (onPage && opened.current) poll();
    opened.current = true;
    const timer = setInterval(poll, onPage ? PAGE_POLL_MS : POLL_MS);
    document.addEventListener('visibilitychange', poll);
    window.addEventListener('online', poll);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
      window.removeEventListener('online', poll);
    };
  }, [userId, onPage, refresh]);

  const value = useMemo(() => ({ info, failed, refresh }), [info, failed, refresh]);
  return <FriendsContext.Provider value={value}>{children}</FriendsContext.Provider>;
}

export const useFriends = (): FriendsState => useContext(FriendsContext);

/** How many people wait for the user's answer, on a menu item. */
export function RequestCount({ className = '' }: { className?: string }) {
  const count = useFriends().info?.incoming.length ?? 0;
  if (!count) return null;
  return (
    <span className={`request-count ${className}`}>
      {count}
      <span className="visually-hidden"> friend {count === 1 ? 'request' : 'requests'}</span>
    </span>
  );
}
