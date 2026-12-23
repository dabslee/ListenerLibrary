import { useEffect, useRef, type RefObject } from 'react';

/** Less than this is a tap that wasn't quite still. */
const SLOP = 6;
/** Let go beyond this it closes; so does a flick (px per ms). */
const FAR = 120;
const FLICK = 0.4;
/** How far back the speed is measured (ms). */
const RECENT = 100;
const SLIDE_MS = 220;
/** Has its own use for a drag (`data-keeps-drag`: the pages of the e-reader). */
const KEEPS_DRAG = 'input, select, textarea, [data-keeps-drag]';

interface Drag {
  finger: number;
  target: Element;
  startX: number;
  startY: number;
  moving: boolean;
  points: Array<{ y: number; t: number }>;
}

/** Whether something between `el` and `sheet` can still scroll up: it goes first. */
function scrolledDown(el: Element | null, sheet: Element): boolean {
  for (; el && el !== sheet; el = el.parentElement) if (el.scrollTop > 0) return true;
  return false;
}

/**
 * Close `sheet` by dragging it down with a finger, anywhere on it: it follows,
 * and slides away or back when let go. What is scrolled down scrolls back up
 * first. `onClose` is called once the sheet is out of sight.
 */
export function useDragDown(sheet: RefObject<HTMLElement | null>, onClose: () => void) {
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const el = sheet.current;
    if (!el) return;
    let drag: Drag | null = null;
    /** Until the click that may follow a drag is over. */
    let dragged = false;
    let closing = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    /** Styled directly: it moves far more often than the page should render. */
    const slide = (y: number, animate: boolean) => {
      el.classList.add('dragging');
      el.style.transition = animate ? `transform ${SLIDE_MS}ms ease-out` : 'none';
      el.style.transform = `translateY(${y}px)`;
    };

    const settle = (away: boolean) => {
      closing = away;
      slide(away ? window.innerHeight : 0, true);
      timer = setTimeout(() => {
        dragged = false;
        if (away) return close.current();
        el.classList.remove('dragging');
        el.style.transition = '';
        el.style.transform = '';
      }, SLIDE_MS);
    };

    const onMove = (e: TouchEvent) => {
      const d = drag;
      const touch = d && [...e.touches].find((t) => t.identifier === d.finger);
      if (!d || !touch) return;
      const y = touch.clientY - d.startY;
      if (!d.moving) {
        // Scrolling, a swipe sideways, or a pinch.
        if (!e.cancelable || y <= -SLOP || e.touches.length > 1 || Math.abs(touch.clientX - d.startX) > Math.max(y, SLOP)) {
          release();
          return;
        }
        if (y > 0) e.preventDefault(); // or the browser starts scrolling
        if (y < SLOP) return;
        d.moving = true;
        dragged = true;
        clearTimeout(timer);
      }
      if (e.cancelable) e.preventDefault();
      d.points = [...d.points.filter((p) => e.timeStamp - p.t <= RECENT), { y: touch.clientY, t: e.timeStamp }];
      slide(Math.max(0, y), false);
    };

    const onEnd = (e: TouchEvent) => {
      const d = drag;
      const touch = d && [...e.changedTouches].find((t) => t.identifier === d.finger);
      if (!d || !touch) return;
      release();
      if (!d.moving) return;
      const from = d.points.find((p) => e.timeStamp - p.t <= RECENT);
      const speed = from && e.timeStamp > from.t ? (touch.clientY - from.y) / (e.timeStamp - from.t) : 0;
      // Far enough, unless it was on its way back up.
      settle(e.type === 'touchend' && (speed > FLICK || (touch.clientY - d.startY > FAR && speed > -FLICK / 2)));
    };

    // What was touched can go meanwhile (a link to the playlist that just
    // ended); its events then no longer reach the sheet.
    const onOrphan = (e: TouchEvent) => {
      if (el.contains(e.currentTarget as Element)) return;
      if (e.type === 'touchmove') onMove(e);
      else onEnd(e);
    };
    const release = () => {
      for (const type of ['touchmove', 'touchend', 'touchcancel'] as const) drag?.target.removeEventListener(type, onOrphan as EventListener);
      drag = null;
    };

    const onStart = (e: TouchEvent) => {
      if (drag || closing || e.touches.length > 1) return;
      dragged = false;
      const target = e.target as Element;
      if (target.closest(KEEPS_DRAG) || scrolledDown(target, el)) return;
      const { identifier, clientX, clientY } = e.changedTouches[0];
      drag = { finger: identifier, target, startX: clientX, startY: clientY, moving: false, points: [] };
      for (const type of ['touchmove', 'touchend', 'touchcancel'] as const) {
        target.addEventListener(type, onOrphan as EventListener, { passive: false });
      }
    };

    // Letting go over a button or link doesn't press it.
    const onClick = (e: MouseEvent) => {
      if (!dragged && !closing) return;
      dragged = false;
      e.preventDefault();
      e.stopPropagation();
    };

    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', onEnd);
    el.addEventListener('click', onClick, true);
    return () => {
      release();
      clearTimeout(timer);
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
      el.removeEventListener('click', onClick, true);
    };
  }, [sheet]);
}
