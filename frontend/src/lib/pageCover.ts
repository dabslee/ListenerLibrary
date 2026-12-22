// The full-screen player is a sheet over the page it was opened from. That
// page stays as it is underneath: it is still there when the sheet is dragged
// down or closed, instead of loading again.

import { createContext, useCallback, useContext, useEffect, useRef } from 'react';
import { useLocation, useNavigate, type Location, type NavigateOptions, type To } from 'react-router';

export const PLAYER_PATH = '/play_focus/';
const PLAYER_RE = /^\/play_focus\/?$/i;

/** Whether the player is over the page. */
export const PageCoverContext = createContext(false);

/** Where a link to the player says it was opened from; kept across reloads. */
export function usePlayerLinkState(): { from: Location } {
  return { from: useLocation() };
}

/** The page to show, and whether the player is over it. */
export function pageUnder(location: Location): { page: Location; covered: boolean } {
  if (!PLAYER_RE.test(location.pathname)) return { page: location, covered: false };
  const from = (location.state as { from?: Location } | null)?.from;
  // Opened by its address: closing it leads home (useGoBack).
  return { page: from?.pathname ? from : { ...location, pathname: '/', search: '', hash: '', state: null, key: 'home' }, covered: true };
}

/** useNavigate for when a page is done with something. Under the player it waits until that is closed. */
export function useNavigateWhenShown(): (to: To, options?: NavigateOptions) => void {
  const navigate = useNavigate();
  const covered = useContext(PageCoverContext);
  const isCovered = useRef(covered);
  const waiting = useRef<[To, NavigateOptions | undefined] | null>(null);
  useEffect(() => {
    isCovered.current = covered;
    if (covered || !waiting.current) return;
    const [to, options] = waiting.current;
    waiting.current = null;
    void navigate(to, options);
  }, [covered, navigate]);
  return useCallback(
    (to, options) => {
      if (isCovered.current) waiting.current = [to, options];
      else void navigate(to, options);
    },
    [navigate],
  );
}
