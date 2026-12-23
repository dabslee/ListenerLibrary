// What the two ways to show the book have in common: page by page
// (pagePaged.ts) and as one long text (pageScrolled.ts).

import type { EbookContent, EbookDocument, EbookPoint } from '../api/types';
import type { DrawnDocument, Paint } from './pageDocument';
import type { ReaderPrefs } from './prefs';
import type { Place } from './types';

/** What is on the screen. */
export interface PageView {
  /** The first sentence that starts here; or the one that goes on here, `offset` characters into it. */
  place: Place;
  offset: number;
  /** The first and last sentence of which something is shown; first > last when there is none. */
  first: number;
  last: number;
  /** In the document, from 0. */
  page: number;
  pages: number;
  /** Whether it is the first or last page of the book. */
  atStart: boolean;
  atEnd: boolean;
}

/** Where to go. Of a document without `sentence` or `id`: to its start. */
export interface Target {
  document: number;
  sentence?: number;
  /** Characters into the sentence. */
  offset?: number;
  /** An element there. */
  id?: string;
  /** To the page the sentence is on, also when it is the first one: a picture may come before it. */
  exact?: boolean;
  /** To the end of the document. */
  end?: boolean;
}

/** Why the view changed: the reader turned the page, something led there, the audio went on, or the text was laid out again. */
export type Cause = 'hand' | 'jump' | 'audio' | 'layout';

export interface SurfaceEvents {
  onView: (view: PageView, cause: Cause) => void;
}

/** From the top of the page. */
export interface Extent {
  top: number;
  bottom: number;
}

export interface Surface {
  go(target: Target, cause: Cause): void;
  /** Turn the page, or scroll as far; false at the end of the book. */
  turn(step: 1 | -1): boolean;
  /** To the first or last page of the document; from there, of the one before or after. */
  turnTo(edge: 'start' | 'end'): void;
  /** Keep the sentence being read on the page, of which `share` (0 to 1) has been read. */
  follow(sentence: number, share: number, isHurried: boolean): void;
  /** Whether something of a sentence is on the screen. */
  isShown(sentence: number): boolean;
  /** How far down the page a sentence is, as far as it is on it; null when it isn't, or can be scrolled to. */
  extent(sentence: number): Extent | null;
  /** Whether a place is. */
  isPointShown(point: EbookPoint): boolean;
  view(): PageView | null;
  setPrefs(prefs: ReaderPrefs): void;
  paint(paint: Paint): void;
  /** What is drawn, for what is selected or tapped in it. */
  drawn(): DrawnDocument[];
  /** A finger dragging the page `dx` px sideways, from where it was put down; null when it is let go. */
  drag(dx: number | null): void;
  destroy(): void;
}

export interface SurfaceSetup {
  parent: HTMLElement;
  content: EbookContent;
  prefs: ReaderPrefs;
  paint: Paint;
  events: SurfaceEvents;
}

/** The document a sentence is in. Pages without text have the number of the sentence after them. */
export function holds(content: EbookContent, document: number, sentence: number): boolean {
  const d = content.documents[document];
  return !!d && sentence >= d.first && sentence < d.first + d.count;
}

/** Nothing on it, not even a picture: some books have such pages between their parts. */
const isBlank = ({ count, html }: EbookDocument) => !count && !/<(?:img|hr|table|svg)\b/i.test(html) && !html.replace(/<[^>]*>|&nbsp;/g, '').trim();

/** The document after `from`, or before it, that has something on it; null at the end of the book. */
export function nextShown(documents: readonly EbookDocument[], from: number, step: 1 | -1): number | null {
  for (let next = from + step; documents[next]; next += step) if (!isBlank(documents[next])) return next;
  return null;
}

export function pixels(length: number): string {
  return `${length}px`;
}

/** Whether things may move on the screen. */
export const mayMove = (prefs: ReaderPrefs): boolean => prefs.animate && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Fast at first. `at` and the result are from 0 to 1. */
export const easeOut = (at: number): number => 1 - (1 - at) ** 3;

/** Links and highlights can be reached with Tab while they are on the screen: another one would move the page. */
export function setTabStops(doc: DrawnDocument, isOnScreen: (rect: DOMRect) => boolean): void {
  for (const el of doc.root.querySelectorAll<HTMLElement>('a[data-to], x-h')) {
    const tabIndex = isOnScreen(el.getBoundingClientRect()) ? 0 : -1;
    if (el.tabIndex !== tabIndex) el.tabIndex = tabIndex;
  }
}
