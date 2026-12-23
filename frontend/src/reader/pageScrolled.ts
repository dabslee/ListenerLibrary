// The book as one long text that scrolls. Only the documents near the screen
// are drawn; the others are as high as they were, or are guessed to be.

import type { EbookPoint } from '../api/types';
import { documentOf } from './bookText';
import { DrawnDocument, type Paint } from './pageDocument';
import { columnsFor, firstWhere } from './pageMath';
import type { ReaderPrefs } from './prefs';
import { easeOut, holds, mayMove, pixels, setTabStops, type Cause, type PageView, type Surface, type SurfaceSetup, type Target } from './pageTypes';

/** Documents this many screens away are drawn, and those further than that no longer. */
const NEAR = 1.5;
const FAR = 4;
const SLIDE_MS = 320;
/** The room above what was gone to. */
const TOP_ROOM = 16;
/** Lines that stay on the screen when it is scrolled by one. */
const OVERLAP = 56;
/** The reader is scrolling: the text doesn't move under them for as long. */
const HANDS_ON_MS = 900;
/** Of the screen: the sentence being read stays between these, and goes to `rest` when it doesn't. */
const READ = { top: 0.06, bottom: 0.72, rest: 0.2 };

interface Section {
  box: HTMLElement;
  doc: DrawnDocument | null;
  /** Measured, or null: guessed. */
  height: number | null;
}

/** Something on the screen, and how far below the top it is. */
interface Anchor {
  element: Element;
  top: number;
}

export class ScrolledSurface implements Surface {
  private readonly scroller = document.createElement('div');
  private readonly sections: Section[];
  private readonly setup: SurfaceSetup;
  private prefs: ReaderPrefs;
  private paints: Paint;
  private anchor: Anchor | null = null;
  /** Pixels per character of HTML, from what was drawn. */
  private density = 0.35;
  private text = 1;
  /** Where the last scrolling from here led to. */
  private expected = 0;
  private slide = 0;
  private frame = 0;
  private handsOnUntil = 0;
  private seen: PageView | null = null;
  private readonly observer: ResizeObserver | null;

  constructor(setup: SurfaceSetup) {
    this.setup = setup;
    this.prefs = setup.prefs;
    this.paints = setup.paint;
    const { scroller } = this;
    scroller.className = 'reader-scroller';
    // Bigger on a wide screen than the pages, so there is no need for a tab stop: the keys scroll it (ReaderPage.tsx).
    scroller.tabIndex = -1;
    this.sections = setup.content.documents.map(() => {
      const box = document.createElement('div');
      box.className = 'reader-section';
      return { box, doc: null, height: null };
    });
    scroller.append(...this.sections.map((s) => s.box));
    setup.parent.append(scroller);
    this.observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(this.onResize);
    this.observer?.observe(setup.parent);
    scroller.addEventListener('scroll', this.onScroll, { passive: true });
    this.size();
  }

  destroy(): void {
    this.observer?.disconnect();
    cancelAnimationFrame(this.frame);
    cancelAnimationFrame(this.slide);
    this.scroller.remove();
  }

  // --- Layout ---

  private get screen(): number {
    return this.scroller.clientHeight || 1;
  }

  private size(): void {
    const { parent } = this.setup;
    if (!parent.clientWidth) return;
    const { text } = columnsFor(parent.clientWidth, { ...this.prefs, columns: 'one' });
    if (text !== this.text) {
      // Another width makes other heights.
      this.density *= this.text > 1 ? this.text / text : 1;
      for (const s of this.sections) s.height = null;
    }
    this.text = text;
    for (const { box } of this.sections) box.style.width = pixels(text);
    this.scroller.style.setProperty('--reader-h', pixels(this.screen));
    this.guessHeights();
  }

  private guessHeights(): void {
    const { documents } = this.setup.content;
    this.sections.forEach((s, i) => {
      if (!s.doc) s.box.style.height = pixels(Math.round(s.height ?? Math.max(24, documents[i].html.length * this.density)));
    });
  }

  private draw(index: number): void {
    const { content } = this.setup;
    const section = this.sections[index];
    const doc = new DrawnDocument(content, index, this.prefs);
    doc.paint(this.paints);
    section.doc = doc;
    section.box.style.height = '';
    section.box.replaceChildren(doc.host);
    doc.fit(this.text, 0);
    // A picture that arrives can need fitting; how high it is comes in with onResize.
    this.observer?.observe(section.box);
    const height = section.box.offsetHeight;
    const { length } = content.documents[index].html;
    if (height && length > 2000) this.density = height / length;
  }

  private clear(index: number): void {
    const section = this.sections[index];
    this.observer?.unobserve(section.box);
    section.height = section.box.offsetHeight;
    section.box.style.height = pixels(section.height);
    section.box.replaceChildren();
    section.doc = null;
  }

  /** Draw what is near the screen, and leave the rest. The text on the screen stays where it is. */
  private drawNear(): void {
    const { sections, screen } = this;
    for (let turns = 0; turns < 8; turns++) {
      const { scrollTop } = this.scroller;
      const at = firstWhere(sections.length, (i) => sections[i].box.offsetTop + sections[i].box.offsetHeight > scrollTop - NEAR * screen);
      let missing = -1;
      for (let i = at; i < sections.length && sections[i].box.offsetTop < scrollTop + (1 + NEAR) * screen; i++) {
        if (sections[i].doc) continue;
        // What is on the screen first.
        const isOnScreen = sections[i].box.offsetTop < scrollTop + screen && sections[i].box.offsetTop + sections[i].box.offsetHeight > scrollTop;
        if (missing < 0 || isOnScreen) missing = i;
        if (isOnScreen) break;
      }
      if (missing < 0) break;
      this.draw(missing);
      this.hold();
    }
    const { scrollTop } = this.scroller;
    sections.forEach(({ doc, box }, i) => {
      if (doc && (box.offsetTop > scrollTop + FAR * screen || box.offsetTop + box.offsetHeight < scrollTop - FAR * screen)) this.clear(i);
    });
  }

  private readonly onResize = (entries: ResizeObserverEntry[]) => {
    if (entries.some((e) => e.target === this.setup.parent)) {
      this.size();
      for (const { doc } of this.sections) doc?.fit(this.text, 0);
    }
    this.hold();
    this.update('layout');
  };

  // --- Moving ---

  private topOf(element: Element): number {
    const rect = Array.from(element.getClientRects()).find((r) => r.height > 0) ?? element.getBoundingClientRect();
    return rect.top - this.scroller.getBoundingClientRect().top;
  }

  private scrollTo(top: number): void {
    this.scroller.scrollTop = top;
    this.expected = this.scroller.scrollTop;
  }

  /** Put the anchor back where it was, after something above it became higher or lower. Safari doesn't do so itself. */
  private hold(): void {
    if (!this.anchor?.element.isConnected) return;
    const moved = this.topOf(this.anchor.element) - this.anchor.top;
    if (Math.abs(moved) >= 1) this.scrollTo(this.scroller.scrollTop + moved);
  }

  private stopSlide(): void {
    cancelAnimationFrame(this.slide);
    this.slide = 0;
  }

  /** Scroll until `element` is `room` px below the top; what is drawn on the way may move it. */
  private lead(element: Element, room: number, animate: boolean, cause: Cause): void {
    this.stopSlide();
    const { scroller } = this;
    const finish = () => {
      this.scrollTo(scroller.scrollTop + this.topOf(element) - room);
      this.anchor = { element, top: this.topOf(element) };
      this.update(cause, true);
    };
    if (!animate) return finish();
    const start = performance.now();
    const far = this.topOf(element) - room;
    const step = (now: number) => {
      const at = Math.min(1, Math.max(0, now - start) / SLIDE_MS);
      if (at >= 1 || !element.isConnected) {
        this.slide = 0;
        finish();
        return;
      }
      this.scrollTo(scroller.scrollTop + this.topOf(element) - room - far * (1 - easeOut(at)));
      this.slide = requestAnimationFrame(step);
    };
    this.slide = requestAnimationFrame(step);
  }

  private readonly onScroll = () => {
    const byHand = !this.slide && Math.abs(this.scroller.scrollTop - this.expected) > 1.5;
    if (!byHand) return;
    this.expected = this.scroller.scrollTop;
    this.handsOnUntil = performance.now() + HANDS_ON_MS;
    this.anchor = null;
    if (!this.frame) {
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.update('hand');
      });
    }
  };

  /** After the text was scrolled or changed. */
  private update(cause: Cause, keepAnchor = cause === 'layout'): void {
    const wasLed = keepAnchor && !!this.anchor?.element.isConnected;
    if (!wasLed) this.anchorHere();
    this.drawNear();
    if (!wasLed) this.anchorHere();
    this.seen = this.look();
    if (!this.seen) return;
    const { top, bottom } = this.scroller.getBoundingClientRect();
    if (bottom > top) for (const { doc } of this.sections) if (doc) setTabStops(doc, (r) => r.height > 0 && r.top >= top && r.bottom <= bottom);
    this.setup.events.onView(this.seen, cause);
  }

  /** The section at the top of the screen. */
  private current(): number {
    const { sections } = this;
    const top = this.scroller.scrollTop + 1;
    return Math.min(sections.length - 1, firstWhere(sections.length, (i) => sections[i].box.offsetTop + sections[i].box.offsetHeight > top));
  }

  private anchorHere(): void {
    const { box, doc } = this.sections[this.current()];
    const { top } = this.scroller.getBoundingClientRect();
    const at = doc?.firstStarting((rect) => rect.bottom > top + 4) ?? 0;
    const element = doc?.numbers[at] === undefined ? box : (doc.sentences.get(doc.numbers[at])![0] ?? box);
    this.anchor = { element, top: this.topOf(element) };
  }

  go(target: Target, cause: Cause): void {
    const { documents } = this.setup.content;
    const index = Math.min(Math.max(0, target.document), documents.length - 1);
    const section = this.sections[index];
    const wasDrawn = !!section.doc;
    if (!section.doc) this.draw(index);
    const doc = section.doc!;
    const { sentence, offset = 0 } = target;
    const { first } = documents[index];
    let element: Element = section.box;
    if (target.id) element = doc.find(target.id) ?? section.box;
    else if (sentence !== undefined && sentence >= first && (target.exact || offset || sentence !== first)) {
      const number = doc.numbers.find((n) => n >= sentence) ?? doc.numbers[doc.numbers.length - 1];
      element = doc.sentences.get(number)?.[0] ?? section.box;
    }
    const { screen } = this;
    if (target.end) return this.lead(section.box, screen - section.box.offsetHeight - TOP_ROOM, false, cause);
    const isNear = wasDrawn && Math.abs(this.topOf(element)) < 1.5 * screen;
    this.lead(element, cause === 'audio' || target.exact ? screen * READ.rest : TOP_ROOM, cause !== 'jump' && isNear && mayMove(this.prefs), cause);
  }

  turn(step: 1 | -1): boolean {
    const { scroller, screen } = this;
    const from = scroller.scrollTop;
    const to = Math.min(Math.max(0, from + step * Math.max(screen / 2, screen - OVERLAP)), scroller.scrollHeight - screen);
    if (Math.abs(to - from) < 2) return false;
    this.slideBy(to - from);
    return true;
  }

  /** Scroll as with a finger, a few lines at a time. */
  scrollBy(distance: number): void {
    this.stopSlide();
    this.scrollTo(this.scroller.scrollTop + distance);
    this.handsOnUntil = performance.now() + HANDS_ON_MS;
    this.update('hand');
  }

  private slideBy(distance: number): void {
    this.anchorHere();
    const { element, top } = this.anchor!;
    this.lead(element, top - distance, mayMove(this.prefs), 'hand');
  }

  turnTo(edge: 'start' | 'end'): void {
    const index = this.current();
    const { box } = this.sections[index];
    const top = this.topOf(box);
    const { length } = this.sections;
    if (edge === 'start') this.go({ document: top > -TOP_ROOM - 4 && index ? index - 1 : index }, 'hand');
    else this.go({ document: top + box.offsetHeight <= this.screen + 4 && index < length - 1 ? index + 1 : index, end: true }, 'hand');
  }

  follow(sentence: number, share: number, isHurried: boolean): void {
    const { content } = this.setup;
    if (this.slide && !isHurried) return;
    if (!isHurried && performance.now() < this.handsOnUntil) return;
    const document = documentOf(content.documents, sentence);
    if (!holds(content, document, sentence)) return;
    const { doc } = this.sections[document];
    const target = { document, sentence, exact: true };
    if (!doc) return this.go(target, 'jump');
    const { screen } = this;
    const { top } = this.scroller.getBoundingClientRect();
    const rect = doc.pointRect(sentence, Math.floor(share * doc.length(sentence)));
    if (!rect) return;
    const start = rect.top - top;
    const end = start + rect.height;
    if (start >= screen * READ.top && end <= screen * READ.bottom) return;
    // At the end of the book it can't get any higher.
    if (end > 0 && start < screen && this.scroller.scrollTop + screen >= this.scroller.scrollHeight - 2 && start > 0) return;
    const element = doc.sentences.get(sentence)![0];
    const into = start - this.topOf(element);
    this.lead(element, screen * READ.rest - into, !isHurried && Math.abs(start) < 2 * screen && mayMove(this.prefs), 'audio');
  }

  drag(): void {
    // The browser scrolls.
  }

  // --- What is on the screen ---

  private look(): PageView | null {
    const { documents } = this.setup.content;
    const index = this.current();
    const { top, bottom } = this.scroller.getBoundingClientRect();
    const { box, doc } = this.sections[index];
    if (!doc) return null;
    // A line that is cut off at the edge isn't on it.
    const next = doc.firstStarting((rect) => rect.top >= top - 2);
    const before = doc.numbers[next - 1];
    const goesOn = before !== undefined && (doc.endRect(before)?.bottom ?? 0) > top + 4;
    let place = { document: index, sentence: doc.numbers[next] ?? documents[index].first + documents[index].count };
    let last = -1;
    for (let i = index; i < this.sections.length && this.sections[i].doc && this.topOf(this.sections[i].box) < bottom - top; i++) {
      const d = this.sections[i].doc!;
      const after = d.firstStarting((rect) => rect.bottom > bottom + 2);
      if (after) last = d.numbers[after - 1];
      // The document before it is at its end.
      if (i > index && place.sentence >= documents[index].first + documents[index].count && !goesOn && after) place = { document: i, sentence: d.numbers[0] };
    }
    if (goesOn && last < place.sentence) place = { document: index, sentence: before };
    const { screen, scroller } = this;
    const pages = Math.max(1, Math.ceil(box.offsetHeight / screen));
    const isAtEnd = scroller.scrollTop + screen >= scroller.scrollHeight - 4;
    return {
      place,
      offset: place.sentence === before && goesOn ? doc.offsetWhere(before, (rect) => rect.top >= top - 2) : 0,
      first: goesOn ? before : last >= place.sentence ? place.sentence : 1,
      last: goesOn ? Math.max(before, last) : last >= place.sentence ? last : 0,
      page: Math.min(pages - 1, Math.max(0, isAtEnd ? pages - 1 : Math.round(-this.topOf(box) / screen))),
      pages,
      atStart: scroller.scrollTop < 2,
      atEnd: isAtEnd,
    };
  }

  view(): PageView | null {
    return this.seen;
  }

  isShown(sentence: number): boolean {
    const doc = this.sections.find((s) => s.doc?.sentences.has(sentence))?.doc;
    const start = doc?.startRect(sentence);
    const end = doc?.endRect(sentence);
    const { top, bottom } = this.scroller.getBoundingClientRect();
    return !!start && !!end && start.top < bottom && end.bottom > top;
  }

  extent(): null {
    // What is being read is kept in the middle.
    return null;
  }

  isPointShown([sentence, offset]: EbookPoint): boolean {
    if (!this.isShown(sentence)) return false;
    const rect = this.sections.find((s) => s.doc?.sentences.has(sentence))!.doc!.pointRect(sentence, offset);
    const { top, bottom } = this.scroller.getBoundingClientRect();
    return !!rect && rect.top >= top - 2 && rect.bottom <= bottom + 2;
  }

  setPrefs(prefs: ReaderPrefs): void {
    const { prefs: old } = this;
    this.prefs = prefs;
    const names = ['size', 'font', 'bold', 'spacing', 'paragraphs', 'margins', 'align'] as const;
    if (names.every((name) => old[name] === prefs[name])) return;
    if (!this.anchor) this.anchorHere();
    this.density *= (prefs.size / old.size) ** 2;
    for (const section of this.sections) {
      section.height = null;
      section.doc?.setPrefs(prefs);
    }
    this.size();
    for (const { doc } of this.sections) doc?.fit(this.text, 0);
    this.hold();
    this.update('layout');
  }

  paint(paint: Paint): void {
    this.paints = paint;
    for (const { doc } of this.sections) doc?.paint(paint);
  }

  drawn(): DrawnDocument[] {
    return this.sections.flatMap((s) => (s.doc ? [s.doc] : []));
  }
}
