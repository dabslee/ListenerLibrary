// Where a page starts out scrolled to. BrowserRouter has no
// <ScrollRestoration> (that needs a data router).
//
// - PUSH (links, navigate()): always the top. Without this a page opened from
//   far down a list would open scrolled down.
// - REPLACE: the top, but only when the path changes (redirects). In-page
//   filters rewrite the query with replace while the user types, which must
//   not jump.
// - POP (back/forward, reload): where the user left it. The browser tries this
//   itself, but before a list has loaded the page is too short to scroll, so
//   this waits for it to grow.

import { useEffect, useLayoutEffect, useRef } from 'react';
import { useNavigationType, type Location } from 'react-router';

const STORAGE_KEY = 'll-scroll';
const REMEMBERED = 50;
/** By then a page has loaded, or has become shorter than it was. */
const SETTLED_MS = 4000;
/** The user scrolls or does something else: leave them be. */
const TAKES_OVER = ['wheel', 'touchstart', 'keydown', 'mousedown'];

function readPositions(): Map<string, number> {
  try {
    return new Map(JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '[]') as Array<[string, number]>);
  } catch {
    return new Map();
  }
}

/** Whether this load is a reload or a return, not a page opened anew. */
function cameBack(): boolean {
  const [load] = performance.getEntriesByType?.('navigation') ?? [];
  return !!load && (load as PerformanceNavigationTiming).type !== 'navigate';
}

function writePositions(positions: Map<string, number>): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...positions].slice(-REMEMBERED)));
  } catch {
    /* private mode */
  }
}

/** `page` stays the same while the full-screen player is over it, and so does its position. */
export default function ScrollToTop({ page }: { page: Location }) {
  const { pathname, search, key } = page;
  // Every entry the browser loaded itself has the key 'default'.
  const entry = key === 'default' ? pathname + search : key;
  const navigationType = useNavigationType();
  const last = useRef(pathname);
  const positions = useRef<Map<string, number> | null>(null);
  positions.current ??= cameBack() ? readPositions() : new Map<string, number>();
  const currentEntry = useRef(entry);
  /** Set while a position is being restored: what the page is on its way to. */
  const target = useRef<number | null>(null);

  useEffect(() => {
    const before = history.scrollRestoration;
    history.scrollRestoration = 'manual';
    const saved = positions.current!;
    const onScroll = () => {
      if (target.current !== null) return;
      saved.delete(currentEntry.current); // last in, last out
      saved.set(currentEntry.current, window.scrollY);
    };
    const onHide = () => writePositions(saved);
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', onHide);
    return () => {
      history.scrollRestoration = before;
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', onHide);
    };
  }, []);

  useLayoutEffect(() => {
    const pathChanged = last.current !== pathname;
    last.current = pathname;
    currentEntry.current = entry;
    target.current = null;
    if (navigationType !== 'POP') {
      if (navigationType === 'PUSH' || pathChanged) window.scrollTo(0, 0);
      return;
    }

    const wanted = positions.current!.get(entry) ?? 0;
    const hold = () => {
      if (Math.abs(window.scrollY - wanted) >= 2) window.scrollTo(0, wanted);
    };
    hold();
    if (!wanted || typeof ResizeObserver === 'undefined') return;
    target.current = wanted;
    // While the page fills in, the browser would keep what is in view in
    // place instead, which here is a placeholder.
    const root = document.documentElement;
    root.style.overflowAnchor = 'none';
    const observer = new ResizeObserver(hold);
    const stop = () => {
      target.current = null;
      root.style.overflowAnchor = '';
      observer.disconnect();
      clearTimeout(timer);
      for (const type of TAKES_OVER) window.removeEventListener(type, stop);
    };
    observer.observe(document.body);
    const timer = setTimeout(stop, SETTLED_MS);
    for (const type of TAKES_OVER) window.addEventListener(type, stop, { passive: true });
    return stop;
    // The key is new on every navigation, and only then. The type changes too
    // when the player opens over the page: not a reason to scroll.
  }, [key, pathname]);

  return null;
}
