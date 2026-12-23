// One document of the book, drawn: its sentences, where they are on the screen,
// and what is marked in them.

import type { EbookAnnotation, EbookContent } from '../api/types';
import { drawPage, type SentenceElements } from '../player/bookPage';
import { paintMarks } from './marks';
import { firstWhere, paragraphExtras } from './pageMath';
import { pageLook, settingsCss } from './pageStyles';
import type { ReaderPrefs } from './prefs';
import { domPoint } from './selection';

const hasSize = (rect: DOMRect) => rect.width > 0 && rect.height > 0;
/** How far to look for a character that takes up room: one at the end of a line may not. */
const NEAR_CHARS = 12;

/** Has text and is one paragraph of it: some books have nothing but `div`s. */
const isParagraph = (el: Element | null): el is HTMLElement =>
  !!el && /^(?:P|DIV)$/.test(el.tagName) && !!el.querySelector('x-s')
  && !el.querySelector('p, div, h1, h2, h3, h4, h5, h6, ul, ol, dl, table, blockquote, section, pre, hr');

/** What is painted besides the reader's own highlights. */
export interface Paint {
  annotations: readonly EbookAnnotation[];
  /** The sentence being read, or -1. */
  now: number;
  /** The sentence to point out for a moment, or -1. */
  flash: number;
}

export class DrawnDocument {
  /** What it is drawn in. */
  readonly host = document.createElement('div');
  readonly root: ShadowRoot;
  readonly sentences: SentenceElements = new Map();
  /** The numbers of its sentences, in order. */
  readonly numbers: number[];
  private readonly settings: HTMLStyleElement;
  private now = -1;
  private flash = -1;
  private paragraphs: ReaderPrefs['paragraphs'];
  private hasGaps = false;

  constructor(content: EbookContent, readonly index: number, prefs: ReaderPrefs) {
    drawPage(this.host, content.documents[index], content, this.sentences, pageLook(content));
    this.root = this.host.shadowRoot!;
    this.paragraphs = prefs.paragraphs;
    this.settings = document.createElement('style');
    this.settings.textContent = settingsCss(prefs);
    this.root.querySelector('html')!.before(this.settings);
    this.numbers = [...this.sentences.keys()].sort((a, b) => a - b);
    for (const link of this.root.querySelectorAll<HTMLElement>('a[data-to]')) {
      link.setAttribute('role', 'link');
      link.tabIndex = -1;
      if (link.hasAttribute('data-note')) link.setAttribute('aria-description', 'Footnote');
    }
  }

  get body(): HTMLElement {
    return this.root.querySelector('body')!;
  }

  setPrefs(prefs: ReaderPrefs): void {
    this.paragraphs = prefs.paragraphs;
    const css = settingsCss(prefs);
    if (css !== this.settings.textContent) this.settings.textContent = css;
  }

  paint({ annotations, now, flash }: Paint): void {
    paintMarks(this.sentences, annotations);
    const change = (from: number, to: number, set: (el: HTMLElement, on: boolean, first: boolean) => void) => {
      if (from === to) return;
      this.sentences.get(from)?.forEach((el, i) => set(el, false, !i));
      this.sentences.get(to)?.forEach((el, i) => set(el, true, !i));
    };
    change(this.now, now, (el, on, first) => {
      el.toggleAttribute('data-now', on);
      if (on && first) el.setAttribute('aria-current', 'true');
      else el.removeAttribute('aria-current');
    });
    change(this.flash, flash, (el, on) => el.toggleAttribute('data-flash', on));
    this.now = now;
    this.flash = flash;
  }

  // --- Where things are, on the screen ---

  /** Where a sentence starts; undefined when it isn't shown. */
  startRect(sentence: number): DOMRect | undefined {
    for (const el of this.sentences.get(sentence) ?? []) {
      const rect = Array.from(el.getClientRects()).find(hasSize);
      if (rect) return rect;
    }
  }

  endRect(sentence: number): DOMRect | undefined {
    for (const el of [...(this.sentences.get(sentence) ?? [])].reverse()) {
      const rect = Array.from(el.getClientRects()).reverse().find(hasSize);
      if (rect) return rect;
    }
  }

  /** Every line of it. */
  rects(sentence: number): DOMRect[] {
    return (this.sentences.get(sentence) ?? []).flatMap((el) => Array.from(el.getClientRects()).filter(hasSize));
  }

  length(sentence: number): number {
    return (this.sentences.get(sentence) ?? []).reduce((total, el) => total + (el.textContent?.length ?? 0), 0);
  }

  /** Where the character at `offset` in a sentence is. */
  pointRect(sentence: number, offset: number): DOMRect | undefined {
    const elements = this.sentences.get(sentence);
    if (!elements) return;
    if (offset <= 0) return this.startRect(sentence);
    const range = document.createRange();
    for (let i = 0; i < NEAR_CHARS; i++) {
      const point = domPoint(elements, offset + i);
      if (!point || point[1] >= point[0].length) break;
      range.setStart(point[0], point[1]);
      range.setEnd(point[0], point[1] + 1);
      const rect = Array.from(range.getClientRects()).find(hasSize);
      if (rect) return rect;
    }
    return this.endRect(sentence);
  }

  /** The first character of a sentence for which `test` is true of where it is. */
  offsetWhere(sentence: number, test: (rect: DOMRect) => boolean): number {
    return firstWhere(this.length(sentence), (offset) => {
      const rect = this.pointRect(sentence, offset);
      return !!rect && test(rect);
    });
  }

  /** The index in `numbers` of the first sentence that starts where `test` is true, given that it is for all after it. */
  firstStarting(test: (rect: DOMRect) => boolean): number {
    const { numbers } = this;
    return firstWhere(numbers.length, (at) => {
      // One that isn't shown counts as the next one that is.
      for (let i = at; i < numbers.length; i++) {
        const rect = this.startRect(numbers[i]);
        if (rect) return test(rect);
      }
      return true;
    });
  }

  /** The element an address in the book leads to. */
  find(id: string): HTMLElement | null {
    return id ? this.root.getElementById(id) : null;
  }

  // --- Fitting ---

  /** Find the gaps between paragraphs, for the reader's own spacing (settingsCss). It has to be on the page, which says how large the book's are. */
  private markGaps(): void {
    if (this.hasGaps || this.paragraphs === 'book' || !this.host.isConnected) return;
    this.hasGaps = true;
    const found: Array<{ above: HTMLElement; el: HTMLElement; gap: number }> = [];
    for (const el of this.body.querySelectorAll<HTMLElement>('p, div')) {
      const above = el.previousElementSibling;
      if (!isParagraph(el) || !isParagraph(above)) continue;
      const [upper, lower] = [getComputedStyle(above), getComputedStyle(el)];
      if ([upper, lower].some(({ display, float }) => display !== 'block' || (float && float !== 'none'))) continue;
      const gap = Math.max(parseFloat(upper.marginBottom) || 0, parseFloat(lower.marginTop) || 0);
      found.push({ above, el, gap: gap / (parseFloat(lower.fontSize) || 16) });
    }
    paragraphExtras(found.map(({ gap }) => gap)).forEach((extra, i) => {
      if (extra === null) return;
      const { above, el } = found[i];
      above.setAttribute('data-gap-below', '');
      el.setAttribute('data-gap', '');
      if (extra) el.style.setProperty('--reader-extra', `${extra}em`);
    });
  }

  /** Change what is too wide for a column, too tight in it, or can't go on on the next page. */
  fit(width: number, height: number): void {
    for (const el of this.root.querySelectorAll('[data-wide], [data-tight], [data-whole]')) {
      for (const name of ['data-wide', 'data-tight', 'data-whole']) el.removeAttribute(name);
    }
    if (width <= 0) return;
    this.markGaps();
    const { body } = this;
    const whole: Element[] = [];
    const tight = new Set<Element>();
    // Measured first and changed after, or each would lay out the page again.
    for (const el of body.querySelectorAll<HTMLElement>(':not(x-s, x-h, br, td, th, tr, tbody, thead, tfoot, col, colgroup, caption, table *)')) {
      if (!/^(?:IMG|TABLE)$/.test(el.tagName) && height > 0 && el.offsetHeight > height * 0.6 && el.childElementCount) {
        const { display, float } = getComputedStyle(el);
        if (float !== 'none' || display.startsWith('inline-') || display === 'table') whole.push(el);
      }
      if (el.offsetWidth < width * 0.4 && /^(?:P|LI|DD|DT|DIV|BLOCKQUOTE|SECTION|H[1-6])$/.test(el.tagName) && el.querySelector(':scope > x-s, :scope > * > x-s')) {
        const { float, display, width: own } = getComputedStyle(el);
        // Narrow because of what is around it, not of itself (a box at the side).
        if (float === 'none' && display !== 'inline' && !display.startsWith('inline-') && parseFloat(own) < width * 0.4) {
          for (let up: Element | null = el; up && up !== body; up = up.parentElement) tight.add(up);
        }
      }
    }
    for (const el of whole) el.setAttribute('data-whole', '');
    for (const el of tight) el.setAttribute('data-tight', '');
    const wide = [...body.querySelectorAll('table')].filter((table) => table.offsetWidth > width + 1 && !table.parentElement!.closest('table'));
    for (const table of wide) table.setAttribute('data-wide', '');
  }
}
