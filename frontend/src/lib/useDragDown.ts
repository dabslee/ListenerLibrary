import { useEffect, useRef, type MouseEvent, type PointerEvent, type RefObject } from 'react';

/** Less than this is a tap that wasn't quite still. */
const SLOP = 6;
/** Let go beyond this it closes; so does a flick (px per ms). */
const FAR = 140;
const FLICK = 0.5;
/** How far back the speed is measured (ms). */
const RECENT = 100;
const SLIDE_MS = 220;

interface Drag {
  pointer: number;
  startX: number;
  startY: number;
  moving: boolean;
  points: Array<{ y: number; t: number }>;
}

/**
 * Close `sheet` by dragging it down with a finger: it follows, and slides away
 * or back when let go. The handlers go on the part it is dragged by, which
 * needs `touch-action: none`.
 */
export function useDragDown(sheet: RefObject<HTMLElement | null>, onClose: () => void) {
  const drag = useRef<Drag | null>(null);
  const dragged = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  /** Styled directly: it moves far more often than the page should render. */
  const slide = (y: number, animate: boolean) => {
    const el = sheet.current;
    if (!el) return;
    el.classList.add('dragging');
    el.style.transition = animate ? `transform ${SLIDE_MS}ms ease-out` : 'none';
    el.style.transform = `translateY(${y}px)`;
  };

  const settle = (close: boolean) => {
    slide(close ? window.innerHeight : 0, true);
    if (close && sheet.current) sheet.current.style.pointerEvents = 'none';
    timer.current = setTimeout(() => {
      if (close) return onClose();
      const el = sheet.current;
      if (!el) return;
      el.classList.remove('dragging');
      el.style.transition = '';
      el.style.transform = '';
    }, SLIDE_MS);
  };

  const end = (e: PointerEvent<HTMLElement>, cancelled: boolean) => {
    const d = drag.current;
    if (d?.pointer !== e.pointerId) return;
    drag.current = null;
    if (!d.moving) return;
    const from = d.points.find((p) => e.timeStamp - p.t <= RECENT);
    const speed = from && e.timeStamp > from.t ? (e.clientY - from.y) / (e.timeStamp - from.t) : 0;
    // Far enough, unless it was on its way back up.
    settle(!cancelled && (speed > FLICK || (e.clientY - d.startY > FAR && speed > -FLICK / 2)));
  };

  return {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.pointerType === 'mouse' || drag.current) return;
      dragged.current = false;
      drag.current = { pointer: e.pointerId, startX: e.clientX, startY: e.clientY, moving: false, points: [] };
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const d = drag.current;
      if (d?.pointer !== e.pointerId) return;
      const y = e.clientY - d.startY;
      if (!d.moving) {
        if (y < SLOP || y < Math.abs(e.clientX - d.startX)) return;
        d.moving = true;
        dragged.current = true;
        clearTimeout(timer.current);
        // What was touched can go (a link to the playlist that just ended).
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }
      d.points = [...d.points.filter((p) => e.timeStamp - p.t <= RECENT), { y: e.clientY, t: e.timeStamp }];
      slide(Math.max(0, y), false);
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => end(e, false),
    onPointerCancel: (e: PointerEvent<HTMLElement>) => end(e, true),
    // Letting go over a button or link doesn't press it.
    onClickCapture: (e: MouseEvent<HTMLElement>) => {
      if (!dragged.current) return;
      dragged.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
  };
}
