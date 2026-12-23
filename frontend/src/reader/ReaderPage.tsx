// The page itself: draws the book one way or the other, and turns fingers,
// mouse and what is selected into what the e-reader does with them.

import { memo, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import type { EbookContent } from '../api/types';
import { addFonts } from '../player/bookPage';
import { declareFont } from '../lib/fonts';
import type { DrawnDocument, Paint } from './pageDocument';
import { swipeTurn, WheelPages, zoneAt, type Zone } from './pageMath';
import { PagedSurface } from './pagePaged';
import { ScrolledSurface } from './pageScrolled';
import type { Cause, PageView, Surface, Target } from './pageTypes';
import type { ReaderPrefs } from './prefs';
import { pointsOf, selectedRange, unionRect, type SelectedRange } from './selection';
import type { TextSelection } from './types';

export type Tap =
  | { kind: 'link'; to: string; isNote: boolean; text: string }
  | { kind: 'mark'; id: string }
  /** `sentence` is null next to the text. */
  | { kind: 'page'; sentence: number | null; zone: Zone };

export interface PageHandlers {
  onView: (view: PageView, cause: Cause) => void;
  onTap: (tap: Tap) => void;
  /** Once what is selected stays the same for a moment; null when nothing is anymore. */
  onSelect: (selection: TextSelection | null) => void;
}

/** Moving less than this is a tap. */
const SLOP = 10;
/** A finger that rests this long selects a word. */
const LONG_PRESS_MS = 420;
/** How long a selection has to stay the same: the handles are dragged without pointer events. */
const SETTLED_MS = 280;
/** A second click within this selects a word. */
const DOUBLE_CLICK_MS = 240;

const rootsOf = (surface: Surface | null) => surface?.drawn().map((d: DrawnDocument) => d.root) ?? [];

function rectsOf({ startContainer, startOffset, endContainer, endOffset }: SelectedRange): DOMRectList {
  const range = document.createRange();
  range.setStart(startContainer, startOffset);
  range.setEnd(endContainer, endOffset);
  return range.getClientRects();
}

/** What can be pressed at `el`, if anything. */
function pressed(el: Element | undefined): Tap | null {
  const link = el?.closest<HTMLElement>('a[data-to]');
  if (link) return { kind: 'link', to: link.dataset.to!, isNote: link.hasAttribute('data-note'), text: link.textContent ?? '' };
  const mark = el?.closest<HTMLElement>('x-h');
  return mark ? { kind: 'mark', id: mark.dataset.h! } : null;
}

interface Press {
  pointer: number;
  x: number;
  y: number;
  at: number;
  isTouch: boolean;
  /** Something was selected: this tap undoes that, and nothing else. */
  hadSelection: boolean;
  /** 'no': it is something else, such as selecting. */
  swipe: 'maybe' | 'yes' | 'no';
  points: Array<{ x: number; at: number }>;
}

export default memo(function ReaderPage({
  content,
  prefs,
  paint,
  start,
  surface,
  handlers,
}: {
  content: EbookContent;
  prefs: ReaderPrefs;
  paint: Paint;
  /** Where to open the book. */
  start: () => Target;
  surface: RefObject<Surface | null>;
  handlers: RefObject<PageHandlers>;
}) {
  const areaRef = useRef<HTMLDivElement>(null);
  const latest = useRef({ prefs, paint, start });
  useLayoutEffect(() => {
    latest.current = { prefs, paint, start };
  });
  const isPaged = prefs.flow === 'pages';

  useEffect(() => addFonts(content), [content.id]);
  useEffect(() => {
    if (prefs.font !== 'book') declareFont(prefs.font);
  }, [prefs.font]);

  // Not by the content itself: the same book can be loaded again.
  useLayoutEffect(() => {
    const view = surface.current?.view();
    const made = new (isPaged ? PagedSurface : ScrolledSurface)({
      parent: areaRef.current!,
      content,
      prefs: latest.current.prefs,
      paint: latest.current.paint,
      events: { onView: (seen, cause) => handlers.current.onView(seen, cause) },
    });
    surface.current = made;
    made.go(view ? { ...view.place, offset: view.offset } : latest.current.start(), 'jump');
    return () => made.destroy();
  }, [content.id, isPaged, surface, handlers]);
  useEffect(
    () => () => {
      surface.current = null;
    },
    [surface],
  );

  useLayoutEffect(() => surface.current?.paint(paint), [paint, surface]);
  useLayoutEffect(() => surface.current?.setPrefs(prefs), [prefs, surface]);

  useEffect(() => {
    const area = areaRef.current!;
    let press: Press | null = null;
    let isMouseDown = false;
    let isDown = false;
    /** What is selected, a finger or the mouse has: the keyboard at most made it longer or shorter. */
    let byPointer = false;
    let swiped = false;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let click: ReturnType<typeof setTimeout> | undefined;
    const wheel = new WheelPages();

    const readSelection = () => {
      const range = selectedRange(rootsOf(surface.current));
      const drawn = surface.current?.drawn() ?? [];
      const doc = range && (drawn.find((d) => d.root.contains(range.startContainer)) ?? drawn.find((d) => d.root.contains(range.endContainer)));
      const points = doc && pointsOf(range, doc.sentences);
      const rect = points && unionRect(rectsOf(range), area.getBoundingClientRect());
      handlers.current.onSelect(points && rect ? { ...points, rect, byPointer } : null);
    };
    const onSelection = () => {
      clearTimeout(settle);
      if (!isMouseDown) settle = setTimeout(readSelection, SETTLED_MS);
    };

    const onDown = (e: PointerEvent) => {
      if (!e.isPrimary) {
        // Two fingers: neither a tap nor a swipe.
        if (press?.swipe === 'yes') surface.current?.drag(null);
        press = null;
        swiped = true;
        return;
      }
      const isTouch = e.pointerType !== 'mouse';
      isMouseDown = !isTouch && e.button === 0;
      isDown = byPointer = true;
      swiped = false;
      const hadSelection = !!selectedRange(rootsOf(surface.current));
      const swipe = isTouch && isPaged && !hadSelection ? 'maybe' : 'no';
      press = { pointer: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp, isTouch, hadSelection, swipe, points: [] };
    };
    const onMove = (e: PointerEvent) => {
      if (!press || press.pointer !== e.pointerId || press.swipe === 'no') return;
      const dx = e.clientX - press.x;
      const dy = e.clientY - press.y;
      if (press.swipe === 'maybe') {
        if (Math.hypot(dx, dy) < SLOP) return;
        const isSwipe = Math.abs(dx) > Math.abs(dy) * 1.2 && e.timeStamp - press.at < LONG_PRESS_MS;
        press.swipe = isSwipe ? 'yes' : 'no';
        if (!isSwipe) return;
        swiped = true;
      }
      press.points = [...press.points.filter((p) => e.timeStamp - p.at < 100), { x: e.clientX, at: e.timeStamp }];
      surface.current?.drag(dx);
    };
    const onUp = (e: PointerEvent) => {
      isMouseDown = false;
      // A button or panel was pressed: what is selected hasn't changed.
      if (isDown) onSelection();
      isDown = false;
      if (!press || press.pointer !== e.pointerId || press.swipe !== 'yes') return;
      const from = press.points.find((p) => e.timeStamp - p.at < 100);
      const speed = from && e.timeStamp > from.at ? (e.clientX - from.x) / (e.timeStamp - from.at) : 0;
      const step = e.type === 'pointerup' ? swipeTurn(e.clientX - press.x, speed, area.clientWidth) : 0;
      press = null;
      if (!step || !surface.current?.turn(step)) surface.current?.drag(null);
    };

    /** The sentence at a click; null next to the text, where there is no word to select. */
    const sentenceOf = (e: MouseEvent) => {
      const number = (e.composedPath()[0] as Element | undefined)?.closest?.<HTMLElement>('[data-s]')?.dataset.s;
      return number === undefined ? null : Number(number);
    };
    const onMouseDown = (e: MouseEvent) => {
      // Clicking fast next to the text turns pages: it would select the nearest word.
      if (e.detail > 1 && sentenceOf(e) === null) e.preventDefault();
    };
    const onClick = (e: MouseEvent) => {
      clearTimeout(click);
      const was = press;
      press = null;
      if (swiped || was?.hadSelection || e.button) return;
      const sentence = sentenceOf(e);
      const isOnWord = sentence !== null && !!was && !was.isTouch;
      if (e.detail > 1 && isOnWord) return;
      if (was && Math.hypot(e.clientX - was.x, e.clientY - was.y) > SLOP) return;
      if (selectedRange(rootsOf(surface.current))) return;
      const target = e.composedPath()[0] as Element | undefined;
      const tap = pressed(target?.closest ? target : undefined);
      if (tap) return handlers.current.onTap(tap);
      const { left, width } = area.getBoundingClientRect();
      const act = () => handlers.current.onTap({ kind: 'page', sentence, zone: isPaged ? zoneAt(e.clientX - left, width) : 'middle' });
      // It may be the first half of a double click on a word.
      if (isOnWord) click = setTimeout(act, DOUBLE_CLICK_MS);
      else act();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const tap = pressed(e.composedPath()[0] as Element);
      if (!tap) return;
      e.preventDefault();
      handlers.current.onTap(tap);
    };

    const onAnyKey = (e: KeyboardEvent) => {
      if (!e.shiftKey) byPointer = false;
    };

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || !isPaged) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      const step = wheel.turn((Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * unit, e.timeStamp);
      if (step) surface.current?.turn(step);
    };

    area.addEventListener('pointerdown', onDown);
    area.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    area.addEventListener('mousedown', onMouseDown);
    area.addEventListener('click', onClick);
    area.addEventListener('keydown', onKey);
    window.addEventListener('keydown', onAnyKey, true);
    area.addEventListener('wheel', onWheel, { passive: false });
    document.addEventListener('selectionchange', onSelection);
    return () => {
      clearTimeout(settle);
      clearTimeout(click);
      area.removeEventListener('pointerdown', onDown);
      area.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      area.removeEventListener('mousedown', onMouseDown);
      area.removeEventListener('click', onClick);
      area.removeEventListener('keydown', onKey);
      window.removeEventListener('keydown', onAnyKey, true);
      area.removeEventListener('wheel', onWheel);
      document.removeEventListener('selectionchange', onSelection);
    };
  }, [isPaged, surface, handlers]);

  return <div ref={areaRef} className={`reader-area ${isPaged ? 'is-paged' : 'is-scrolled'}`} data-keeps-drag="" />;
});
