// Keeps the line being read aloud in view (the transcript, the book) until
// the listener scrolls away from it.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

/** Scrolling this far by hand stops following; less is a tap that wasn't
 * quite still. */
const UNFOLLOW_PX = 24;
/** Scrolling that goes on after a finger lifts or a wheel stops (momentum). */
const MANUAL_SCROLL_TAIL_MS = 1000;

/**
 * `active` is the number of the current line, -1 when there is none.
 * `scrollToActive` puts it in view, and `getScrollTop` says how far what it
 * is in is scrolled. The handlers go on what the listener scrolls. While the
 * seek bar is dragged (`scrubbing`) the current line is always followed, and
 * at once: smooth scrolling would lag behind.
 */
export function useFollow(active: number, scrollToActive: (behavior?: ScrollBehavior) => void, getScrollTop: () => number, scrubbing = false) {
  const [following, setFollowing] = useState(true);
  /**
   * The listener's own scrolling: a finger on the text, or a wheel
   * turning (until `until`), and how far it was scrolled when that began.
   * Only scrolling it actually moves by UNFOLLOW_PX stops following: a tap,
   * or dragging the sheet down to close it, moves a finger but not the text.
   */
  const manual = useRef<{ top: number; touching: boolean; until: number } | null>(null);
  /** Schedules the catch-up once a manual scroll is over (set by the effect below). */
  const manualEnded = useRef<(() => void) | null>(null);

  // Read by the catch-up and the handlers below, which run outside a render.
  const latest = useRef({ following, active, scrollToActive, getScrollTop, scrubbing });
  useEffect(() => {
    latest.current = { following, active, scrollToActive, getScrollTop, scrubbing };
  });

  // They are looking for another place now, wherever they had scrolled to.
  useLayoutEffect(() => {
    if (!scrubbing) return;
    manual.current = null;
    setFollowing(true);
  }, [scrubbing]);

  const inManualScroll = useCallback(() => {
    const m = manual.current;
    return !!m && (m.touching || performance.now() < m.until);
  }, []);
  /** Put the current line in view now, if following and nobody is scrolling. */
  const catchUp = useCallback(
    (behavior?: ScrollBehavior) => {
      const now = latest.current;
      if (now.following && now.active >= 0 && !inManualScroll()) now.scrollToActive(now.scrubbing ? 'auto' : behavior);
    },
    [inManualScroll],
  );

  // Keep the current line in view until the listener scrolls or searches.
  // Not while they have a finger on it or are scrolling: that would move the
  // text under them (and read as their own scrolling).
  useEffect(() => catchUp(), [following, active, scrubbing, catchUp]);

  // Locking the phone or leaving the app: the touch that was under way may
  // never report its end (which would hold off following for good), and a
  // scroll made while the page was hidden may not have happened. Coming back
  // jumps straight to the current line.
  useEffect(() => {
    let tail: ReturnType<typeof setTimeout> | undefined;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        manual.current = null;
        return;
      }
      catchUp('auto');
    };
    const onPageShow = () => catchUp('auto');
    // Line changes skipped during a manual scroll that didn't stop following.
    const onManualEnd = () => {
      clearTimeout(tail);
      tail = setTimeout(() => catchUp(), MANUAL_SCROLL_TAIL_MS + 50);
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onPageShow);
    manualEnded.current = onManualEnd;
    return () => {
      clearTimeout(tail);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onPageShow);
      manualEnded.current = null;
    };
  }, [catchUp]);

  const handlers = useMemo(() => {
    const begin = (touching: boolean) => {
      if (latest.current.scrubbing) return;
      // A wheel keeps turning: measure from where this burst of it began.
      if (touching || !inManualScroll()) manual.current = { top: latest.current.getScrollTop(), touching, until: 0 };
      manual.current!.touching ||= touching;
      manual.current!.until = performance.now() + MANUAL_SCROLL_TAIL_MS;
      if (!touching) manualEnded.current?.();
    };
    const endTouch = () => {
      if (!manual.current) return;
      manual.current.touching = false;
      manual.current.until = performance.now() + MANUAL_SCROLL_TAIL_MS;
      manualEnded.current?.();
    };
    return { onWheel: () => begin(false), onTouchStart: () => begin(true), onTouchEnd: endTouch, onTouchCancel: endTouch };
  }, [inManualScroll]);

  const onScroll = useCallback(() => {
    if (manual.current && inManualScroll() && Math.abs(latest.current.getScrollTop() - manual.current.top) > UNFOLLOW_PX) {
      setFollowing(false);
    }
  }, [inManualScroll]);

  return { following, setFollowing, catchUp, handlers, onScroll };
}
