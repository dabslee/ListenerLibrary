// The arithmetic of cutting a document into pages. A document is laid out in
// CSS columns, side by side in one long row; a page shows one or two of them.

import type { ReaderPrefs } from './prefs';

/** Everything in whole CSS pixels. */
export interface Columns {
  /** How wide a page is; the next one starts exactly this much further. */
  page: number;
  /** Columns on a page. */
  count: number;
  /** From one column to the next. */
  pitch: number;
  /** The text in a column, and what is left on either side of it. */
  text: number;
  margin: number;
}

const MARGINS: Record<ReaderPrefs['margins'], { least: number; share: number; text: number }> = {
  narrow: { least: 12, share: 0.03, text: 860 },
  normal: { least: 22, share: 0.055, text: 680 },
  wide: { least: 38, share: 0.11, text: 540 },
};
/** Room for the text from which there are two columns. */
const TWO_COLUMNS = 900;
/** A column narrower than this many times the text size is no use. */
const LEAST_EMS = 17;
/** Most of a page that is left over at its side to have whole pixels. */
const MAX_LOSS = 24;

export function columnsFor(width: number, { margins, size, columns }: Pick<ReaderPrefs, 'margins' | 'size' | 'columns'>, pixelRatio = 1): Columns {
  const { least, share, text: most } = MARGINS[margins];
  const scale = size / 100;
  const marginOf = (pitch: number) =>
    Math.round(Math.max(Math.min(Math.max(least, pitch * share), pitch / 5), (pitch - most * Math.max(1, scale)) / 2));
  const half = Math.floor(width / 2);
  const isWide = width - 2 * marginOf(half) >= TWO_COLUMNS && half - 2 * marginOf(half) >= LEAST_EMS * 18 * scale;
  const count = columns === 'auto' && isWide ? 2 : 1;
  const pitch = wholePixels(Math.floor(width / count), pixelRatio);
  const margin = marginOf(pitch);
  return { page: pitch * count, count, pitch, text: pitch - 2 * margin, margin };
}

/** The largest length up to `length` that is a whole number of the screen's own pixels, too. */
function wholePixels(length: number, pixelRatio: number): number {
  for (let less = 0; less <= Math.min(MAX_LOSS, length / 4); less++) {
    const pixels = (length - less) * pixelRatio;
    if (Math.abs(pixels - Math.round(pixels)) < 0.01) return length - less;
  }
  return length;
}

/** The first of `length` items for which `test` is true, which it stays for the rest; `length` when there is none. */
export function firstWhere(length: number, test: (index: number) => boolean): number {
  let low = 0;
  let high = length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (test(mid)) high = mid;
    else low = mid + 1;
  }
  return low;
}

/**
 * How far to move the page down (or up, below 0) for a line on it to be clear
 * of what lies over the page. It stays where it is (`shift`) if that will do.
 */
export function shiftFor(line: { top: number; bottom: number }, clear: { top: number; bottom: number }, shift: number): number {
  const isClear = (by: number) => line.top + by >= clear.top && line.bottom + by <= clear.bottom;
  if (isClear(shift)) return shift;
  // In two columns it can be at the bottom of one and the top of the other.
  if (isClear(0) || line.bottom - line.top > clear.bottom - clear.top) return 0;
  return Math.round(line.top < clear.top ? clear.top - line.top : clear.bottom - line.bottom);
}

export type Zone = 'back' | 'middle' | 'forward';
/** What tapping at `x` does when the pages lie next to each other. */
export function zoneAt(x: number, width: number): Zone {
  return x < width * 0.25 ? 'back' : x > width * 0.75 ? 'forward' : 'middle';
}

const SWIPE_PX = 40;
/** px per ms */
const FLICK = 0.3;
/** Which way a horizontal drag of `dx` turns the page: 1 is forward. */
export function swipeTurn(dx: number, speed: number, width: number): -1 | 0 | 1 {
  const isFlick = Math.abs(speed) > FLICK && Math.abs(dx) > 12 && Math.sign(speed) === Math.sign(dx);
  const isFar = Math.abs(dx) > Math.max(SWIPE_PX, width * 0.2) && !(Math.abs(speed) > FLICK && Math.sign(speed) !== Math.sign(dx));
  return isFlick || isFar ? (dx < 0 ? 1 : -1) : 0;
}

/** A pause this long between two turns of the wheel (ms) starts another gesture. */
const WHEEL_PAUSE = 140;
/** Turns the wheel into pages: one per gesture, however long a trackpad goes on. */
export class WheelPages {
  private last = -Infinity;
  private turned = -Infinity;
  private size = 0;
  private sum = 0;

  /** The page to turn for this event, if any: 1 is forward. `delta` in px. */
  turn(delta: number, now: number): -1 | 0 | 1 {
    const size = Math.abs(delta);
    const paused = now - this.last > WHEEL_PAUSE;
    // Another flick while the last one is still running out.
    const again = now - this.turned > 250 && size > this.size * 1.6 + 12;
    if (paused || again) this.sum = 0;
    const isOver = !paused && !again && this.turned > -Infinity && this.sum === Infinity;
    this.last = now;
    this.size = size;
    if (isOver) return 0;
    this.sum += delta;
    if (Math.abs(this.sum) < 20) return 0;
    const step = this.sum > 0 ? 1 : -1;
    this.sum = Infinity;
    this.turned = now;
    return step;
  }
}

/** A gap larger than this (in em) is no paragraph spacing, but a break. */
const MAX_USUAL_GAP = 1.5;
/** Gaps that differ by less look the same. */
const SAME_GAP = 0.25;

/**
 * Of the gaps between a document's paragraphs (in em), what each has on top of
 * the usual one. Many books mark a new scene, or a title, by nothing but that,
 * so it stays whatever spacing the reader picks. null for a smaller gap: lines
 * that belong together, as in a poem.
 */
export function paragraphExtras(gaps: readonly number[]): Array<number | null> {
  const counts = new Map<number, number>();
  for (const gap of gaps) {
    const rounded = Math.round(gap * 20) / 20;
    if (rounded <= MAX_USUAL_GAP) counts.set(rounded, (counts.get(rounded) ?? 0) + 1);
  }
  let usual = 0;
  let most = 0;
  for (const [gap, count] of counts) {
    if (count > most || (count === most && gap < usual)) [usual, most] = [gap, count];
  }
  return gaps.map((gap) => {
    const extra = gap - usual;
    if (extra <= -SAME_GAP) return null;
    return extra < SAME_GAP ? 0 : Math.round(extra * 100) / 100;
  });
}
