// The book page by page. One document at a time is laid out in columns, in a
// box that shows one page of them and is moved with scrollLeft.

import type { EbookPoint } from '../api/types';
import { documentOf } from './bookText';
import { DrawnDocument, type Paint } from './pageDocument';
import { columnsFor, type Columns } from './pageMath';
import type { ReaderPrefs } from './prefs';
import { selectedRange } from './selection';
import { easeOut, holds, mayMove, nextShown, pixels, setTabStops, type Cause, type Extent, type PageView, type Surface, type SurfaceSetup, type Target } from './pageTypes';

const SLIDE_MS = 240;
/** Above and below the text: some fonts have letters that are higher than their line. */
const BLEED = 10;
/** Two pages turned faster than this don't slide. */
const HURRY_MS = 160;
/** The browser scrolls to what a screen reader reads or Tab reaches: that is over by then. */
const SCROLLED_MS = 90;

/** What stays on the page when the text is laid out again. */
type Anchor = { edge: 'start' | 'end' } | { element: Element } | { sentence: number; offset: number };

export class PagedSurface implements Surface {
  private readonly box = document.createElement('div');
  private readonly sheet = document.createElement('div');
  /** Makes the box scroll as far as whole pages. */
  private readonly rest = document.createElement('div');
  private readonly setup: SurfaceSetup;
  private prefs: ReaderPrefs;
  private paints: Paint;
  private doc: DrawnDocument | null = null;
  private columns: Columns = { page: 1, count: 1, pitch: 1, text: 1, margin: 0 };
  private width = 0;
  private height = 0;
  private page = 0;
  private pages = 1;
  private anchor: Anchor = { edge: 'start' };
  /** Sentence -> the columns it starts and ends in, until the next layout. */
  private spans = new Map<number, { from: number; to: number } | null>();
  private frame = 0;
  private slideFrame = 0;
  private turnedAt = 0;
  /** The page was turned by hand, and the audio hasn't been on it since. */
  private byHand = false;
  private dragged: number | null = null;
  private scrolled: ReturnType<typeof setTimeout> | undefined;
  private seen: PageView | null = null;
  private readonly observer: ResizeObserver | null;

  constructor(setup: SurfaceSetup) {
    this.setup = setup;
    this.prefs = setup.prefs;
    this.paints = setup.paint;
    this.box.className = 'reader-box';
    this.sheet.className = 'reader-sheet';
    this.rest.className = 'reader-rest';
    this.box.append(this.sheet, this.rest);
    setup.parent.append(this.box);
    this.box.addEventListener('scroll', this.onScroll);
    document.fonts?.addEventListener?.('loadingdone', this.layoutSoon);
    this.observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(this.layoutSoon);
    this.observer?.observe(setup.parent);
    this.size();
  }

  destroy(): void {
    this.observer?.disconnect();
    document.fonts?.removeEventListener?.('loadingdone', this.layoutSoon);
    cancelAnimationFrame(this.frame);
    cancelAnimationFrame(this.slideFrame);
    clearTimeout(this.scrolled);
    // What is still on its way would report pages that are gone.
    this.box.removeEventListener('scroll', this.onScroll);
    this.doc = null;
    this.box.remove();
  }

  // --- Layout ---

  /** Take the size of the screen. Returns whether there is any. */
  private size(): boolean {
    const { clientWidth, clientHeight } = this.setup.parent;
    if (!clientWidth || !clientHeight) return false;
    const { box, sheet } = this;
    this.columns = columnsFor(clientWidth, this.prefs, window.devicePixelRatio || 1);
    this.width = clientWidth;
    this.height = clientHeight;
    const { page, count, text, margin } = this.columns;
    box.style.width = pixels(page);
    box.style.height = pixels(clientHeight + 2 * BLEED);
    box.style.top = pixels(-BLEED);
    sheet.style.top = pixels(BLEED);
    box.style.left = pixels(Math.floor((clientWidth - page) / 2));
    sheet.style.height = pixels(clientHeight);
    sheet.style.padding = `0 ${margin}px`;
    sheet.style.columns = `${count} ${text}px`;
    sheet.style.columnGap = pixels(margin * 2);
    sheet.style.setProperty('--reader-h', pixels(clientHeight));
    return true;
  }

  private readonly layoutSoon = () => {
    if (!this.frame) this.frame = requestAnimationFrame(() => this.layout());
  };

  /** Lay out the text again, keeping the place. */
  private layout(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (!this.doc) return;
    const { clientWidth, clientHeight } = this.setup.parent;
    if (clientWidth !== this.width || clientHeight !== this.height) this.settle();
    if (!this.size()) return;
    this.measure();
    this.show(this.pageOf(this.anchor), false);
    this.report('layout');
  }

  private measure(): void {
    const { doc, columns, height } = this;
    if (!doc) return;
    doc.host.style.paddingTop = '';
    doc.fit(columns.text, height);
    this.spans.clear();
    // Not by how far it can scroll: a wide table in the last column sticks out.
    let last = 0;
    const texts = document.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node: Node | null = lastInside(texts); node; node = texts.previousNode()) {
      if (!node.textContent?.trim()) continue;
      range.selectNodeContents(node);
      const rects = Array.from(range.getClientRects()).filter((r) => r.width && r.height);
      if (!rects.length) continue;
      last = this.columnOf(rects[rects.length - 1]);
      break;
    }
    for (const el of doc.body.querySelectorAll('img, hr')) {
      const rect = el.getBoundingClientRect();
      if (rect.width && rect.height) last = Math.max(last, this.columnOf(rect));
    }
    this.pages = Math.floor(last / columns.count) + 1;
    this.rest.style.left = pixels(this.pages * columns.page - 1);
    // A cover is in the middle.
    const empty = doc.numbers.length || this.pages > 1 ? 0 : Math.floor((height - doc.host.offsetHeight) / 2);
    if (empty > 0) doc.host.style.paddingTop = pixels(empty);
  }

  /** The column something is in. The sheet moves with the page, so it is measured from there. */
  private columnOf(rect: DOMRect): number {
    const x = rect.left + Math.min(rect.width, 2) / 2 - this.sheet.getBoundingClientRect().left;
    return Math.max(0, Math.floor(x / this.columns.pitch));
  }

  private spanOf(sentence: number): { from: number; to: number } | null {
    let span = this.spans.get(sentence);
    if (span === undefined) {
      const start = this.doc?.startRect(sentence);
      const end = this.doc?.endRect(sentence);
      span = start && end ? { from: this.columnOf(start), to: this.columnOf(end) } : null;
      this.spans.set(sentence, span);
    }
    return span;
  }

  private pageOf(anchor: Anchor): number {
    if ('edge' in anchor) return anchor.edge === 'end' ? this.pages - 1 : 0;
    const { count } = this.columns;
    if ('element' in anchor) return Math.floor(this.columnOf(firstRect(anchor.element)) / count);
    const rect = this.doc?.pointRect(anchor.sentence, anchor.offset);
    if (rect) return Math.floor(this.columnOf(rect) / count);
    // Not shown: where the text goes on after it.
    const next = this.doc?.numbers.find((n) => n > anchor.sentence && this.spanOf(n));
    return next === undefined ? 0 : Math.floor(this.spanOf(next)!.from / count);
  }

  // --- Going places ---

  go(target: Target, cause: Cause): void {
    const { content } = this.setup;
    const document = Math.min(Math.max(0, target.document), content.documents.length - 1);
    const from = this.doc?.index;
    const isNew = from !== document;
    if (isNew) this.draw(document);
    const first = content.documents[document].first;
    const { sentence, offset = 0 } = target;
    const element = target.id ? this.doc!.find(target.id) : null;
    if (target.end) this.anchor = { edge: 'end' };
    else if (element) this.anchor = { element };
    else if (sentence === undefined || !this.doc!.numbers.length || sentence < first || (!target.exact && sentence === first && !offset)) this.anchor = { edge: 'start' };
    else this.anchor = { sentence, offset };
    const hurried = cause === 'jump' || this.isHurried();
    const page = this.pageOf(this.anchor);
    if (!isNew) this.show(page, !hurried);
    else {
      this.show(page, false);
      if (!hurried && from !== undefined && Math.abs(from - document) === 1) this.slideIn(document > from ? 1 : -1);
    }
    this.report(cause);
  }

  private isHurried(): boolean {
    const now = performance.now();
    const hurried = now - this.turnedAt < HURRY_MS;
    this.turnedAt = now;
    return hurried || !mayMove(this.prefs);
  }

  private draw(index: number): void {
    const { content } = this.setup;
    this.doc = new DrawnDocument(content, index, this.prefs);
    this.doc.paint(this.paints);
    this.doc.root.addEventListener('load', this.layoutSoon, true);
    this.sheet.replaceChildren(this.doc.host);
    // It had no size yet, or it changed since.
    this.size();
    this.measure();
  }

  turn(step: 1 | -1): boolean {
    if (!this.doc) return false;
    // A picture just came in, say: there may be more pages now.
    if (this.frame) this.layout();
    const { page, pages } = this;
    if (page + step >= 0 && page + step < pages) {
      this.show(page + step, !this.isHurried());
      this.anchorHere();
      this.report('hand');
      return true;
    }
    const { documents } = this.setup.content;
    const here = this.doc.index;
    const next = nextShown(documents, here, step);
    if (next === null) return false;
    this.go({ document: next, end: step < 0 }, 'hand');
    return true;
  }

  turnTo(edge: 'start' | 'end'): void {
    if (!this.doc) return;
    const step = edge === 'start' ? -1 : 1;
    if (this.page === (edge === 'start' ? 0 : this.pages - 1)) this.turn(step);
    this.go({ document: this.doc.index, end: edge === 'end' }, 'hand');
  }

  /** Before the text is laid out in another way: it is about the last page as it is now. */
  private settle(): void {
    if ('edge' in this.anchor && this.anchor.edge === 'end') this.anchorHere();
  }

  /** What is on this page stays on it, until it is turned again. */
  private anchorHere(): void {
    const view = this.look();
    if (!view || !this.doc) return;
    if (view.first <= view.last) this.anchor = { sentence: view.place.sentence, offset: view.offset };
    else {
      const element = [...this.doc.body.querySelectorAll('img, table, hr, p, div')].find((el) => this.isColumnShown(this.columnOf(firstRect(el))));
      this.anchor = element ? { element } : { edge: this.page ? 'end' : 'start' };
    }
  }

  follow(sentence: number, share: number, isHurried: boolean): void {
    const { content } = this.setup;
    if (!this.doc || !holds(content, this.doc.index, sentence)) {
      const document = documentOf(content.documents, sentence);
      if (holds(content, document, sentence)) this.go({ document, sentence, exact: true }, isHurried ? 'jump' : 'audio');
      if (!this.doc || !holds(content, this.doc.index, sentence)) return;
    }
    const span = this.spanOf(sentence);
    if (!span) return;
    const { count } = this.columns;
    let page = Math.floor(span.from / count);
    let offset = 0;
    if (Math.floor(span.to / count) !== page) {
      const rect = share > 0 ? this.doc.pointRect(sentence, Math.floor(share * this.doc.length(sentence))) : undefined;
      const now = rect ? Math.floor(this.columnOf(rect) / count) : page;
      if (now > page) {
        page = now;
        offset = this.doc.offsetWhere(sentence, (r) => Math.floor(this.columnOf(r) / count) >= now);
      }
    }
    // Someone who turns the page a moment before the narrator gets there
    // isn't taken back.
    if (this.byHand && !isHurried && page !== this.page && this.isShown(sentence)) return;
    this.byHand = false;
    this.anchor = { sentence, offset };
    if (page === this.page) return;
    this.show(page, !isHurried && !this.isHurried());
    this.report('audio');
  }

  // --- Moving ---

  private get left(): number {
    return this.page * this.columns.page;
  }

  private show(page: number, animate: boolean): void {
    this.page = Math.min(Math.max(0, page), this.pages - 1);
    this.dragged = null;
    this.sheet.style.transform = '';
    cancelAnimationFrame(this.slideFrame);
    this.slideFrame = 0;
    const { box } = this;
    const to = this.left;
    const from = box.scrollLeft;
    if (!animate || from === to) box.scrollLeft = to;
    else {
      const start = performance.now();
      const step = (now: number) => {
        const at = Math.min(1, Math.max(0, now - start) / SLIDE_MS);
        box.scrollLeft = at < 1 ? Math.round(from + (to - from) * easeOut(at)) : to;
        this.slideFrame = at < 1 ? requestAnimationFrame(step) : 0;
      };
      this.slideFrame = requestAnimationFrame(step);
    }
  }

  /** Another document comes in from the side the page is turned to. */
  private slideIn(step: 1 | -1): void {
    this.sheet.animate?.([{ transform: `translateX(${step * this.columns.page}px)` }, { transform: 'none' }], { duration: SLIDE_MS, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
  }

  drag(dx: number | null): void {
    if (dx === null) {
      if (this.dragged !== null) this.show(this.page, mayMove(this.prefs));
      return;
    }
    if (!mayMove(this.prefs)) return;
    cancelAnimationFrame(this.slideFrame);
    this.slideFrame = 0;
    this.dragged = dx;
    const to = this.left - dx;
    const last = (this.pages - 1) * this.columns.page;
    this.box.scrollLeft = Math.round(Math.min(Math.max(0, to), last));
    // Nothing next to it: it gives way a little.
    const over = to < 0 ? to : to > last ? to - last : 0;
    this.sheet.style.transform = over ? `translateX(${Math.round(-over / 3)}px)` : '';
  }

  private readonly onScroll = () => {
    if (this.slideFrame || this.dragged !== null) return;
    if (this.box.scrollTop) this.box.scrollTop = 0;
    if (Math.abs(this.box.scrollLeft - this.left) < 1) return;
    clearTimeout(this.scrolled);
    if (this.doc && selectedRange([this.doc.root])) {
      this.box.scrollLeft = this.left;
      return;
    }
    // Something there got the focus, or is being read by a screen reader: go to its page.
    this.scrolled = setTimeout(() => {
      const page = Math.round(this.box.scrollLeft / this.columns.page);
      const isOther = page !== this.page;
      this.show(page, false);
      if (!isOther) return;
      this.anchorHere();
      this.report('hand');
    }, SCROLLED_MS);
  };

  // --- What is on the page ---

  private isColumnShown(column: number): boolean {
    return Math.floor(column / this.columns.count) === this.page;
  }

  private look(): PageView | null {
    const { doc, page, pages } = this;
    if (!doc) return null;
    const { documents } = this.setup.content;
    const from = page * this.columns.count;
    const to = from + this.columns.count;
    const { numbers } = doc;
    const next = doc.firstStarting((rect) => this.columnOf(rect) >= from);
    const after = doc.firstStarting((rect) => this.columnOf(rect) >= to);
    const before = numbers[next - 1];
    const goesOn = before !== undefined && (this.spanOf(before)?.to ?? -1) >= from;
    const starts = next < after;
    const { first, count } = documents[doc.index];
    const sentence = starts ? numbers[next] : goesOn ? before : (numbers[next] ?? first + count);
    return {
      place: { document: doc.index, sentence },
      offset: starts || !goesOn ? 0 : doc.offsetWhere(before, (rect) => this.columnOf(rect) >= from),
      first: goesOn ? before : starts ? numbers[next] : 1,
      last: starts ? numbers[after - 1] : goesOn ? before : 0,
      page,
      pages,
      atStart: !page && nextShown(documents, doc.index, -1) === null,
      atEnd: page === pages - 1 && nextShown(documents, doc.index, 1) === null,
    };
  }

  private report(cause: Cause): void {
    if (cause !== 'layout') this.byHand = cause === 'hand';
    this.seen = this.look();
    if (!this.seen || !this.doc) return;
    const { left, width } = this.sheet.getBoundingClientRect();
    if (width) {
      const from = left + this.left;
      setTabStops(this.doc, (rect) => rect.width > 0 && rect.left >= from && rect.left < from + this.columns.page);
    }
    this.setup.events.onView(this.seen, cause);
  }

  view(): PageView | null {
    return this.seen;
  }

  isShown(sentence: number): boolean {
    if (!this.doc || !holds(this.setup.content, this.doc.index, sentence)) return false;
    const span = this.spanOf(sentence);
    const { count } = this.columns;
    return !!span && Math.floor(span.from / count) <= this.page && Math.floor(span.to / count) >= this.page;
  }

  extent(sentence: number): Extent | null {
    if (!this.isShown(sentence)) return null;
    const { top } = this.sheet.getBoundingClientRect();
    const rects = this.doc!.rects(sentence).filter((rect) => this.isColumnShown(this.columnOf(rect)));
    if (!rects.length) return null;
    return { top: Math.min(...rects.map((r) => r.top)) - top, bottom: Math.max(...rects.map((r) => r.bottom)) - top };
  }

  isPointShown([sentence, offset]: EbookPoint): boolean {
    if (!this.isShown(sentence)) return false;
    const rect = this.doc!.pointRect(sentence, offset);
    return !!rect && this.isColumnShown(this.columnOf(rect));
  }

  setPrefs(prefs: ReaderPrefs): void {
    const { prefs: old } = this;
    this.prefs = prefs;
    const names = ['size', 'font', 'bold', 'spacing', 'paragraphs', 'margins', 'align', 'columns'] as const;
    if (names.every((name) => old[name] === prefs[name])) return;
    this.settle();
    this.doc?.setPrefs(prefs);
    this.layout();
  }

  paint(paint: Paint): void {
    this.paints = paint;
    this.doc?.paint(paint);
  }

  drawn(): DrawnDocument[] {
    return this.doc ? [this.doc] : [];
  }
}

/** The last node there is, from which previousNode() goes on. */
function lastInside(walker: TreeWalker): Node | null {
  let node: Node | null = null;
  for (let next = walker.lastChild(); next; next = walker.lastChild()) node = next;
  return node;
}

/** The first line of something that may go on on the next page. */
function firstRect(el: Element): DOMRect {
  return Array.from(el.getClientRects()).find((r) => r.height > 0) ?? el.getBoundingClientRect();
}
