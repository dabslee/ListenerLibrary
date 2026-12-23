// What is selected in a page. It is in a shadow root, where each browser tells
// it in another way, and is turned into places in the text: a sentence, and how
// many characters into it.

import type { EbookPoint } from '../api/types';
import type { SentenceElements } from '../player/bookPage';
import { isBefore } from './marks';
import type { TextSelection } from './types';

export interface SelectedRange {
  startContainer: Node;
  startOffset: number;
  endContainer: Node;
  endOffset: number;
}

type ComposedRanges = (...args: unknown[]) => SelectedRange[];

const isEmpty = (r: SelectedRange) => r.startContainer === r.endContainer && r.startOffset === r.endOffset;

/** The selection in one of `roots`, or null when there is none. */
export function selectedRange(roots: readonly ShadowRoot[]): SelectedRange | null {
  const selection = document.getSelection();
  const isInside = (r: SelectedRange) => roots.some((root) => root.contains(r.startContainer) || root.contains(r.endContainer));
  const pick = (ranges: readonly SelectedRange[]) => ranges.find((r) => !isEmpty(r) && isInside(r)) ?? null;
  const composed = (selection as { getComposedRanges?: ComposedRanges } | null)?.getComposedRanges;
  if (composed) {
    for (const args of [[{ shadowRoots: roots }], [...roots]]) {
      try {
        const found = pick(composed.apply(selection, args));
        if (found) return found;
      } catch {
        /* Safari 17 takes the roots themselves */
      }
    }
  }
  for (const root of roots) {
    const own = (root as { getSelection?: () => Selection | null }).getSelection?.();
    const found = own?.rangeCount ? pick([own.getRangeAt(0)]) : null;
    if (found) return found;
  }
  return selection?.rangeCount ? pick([selection.getRangeAt(0)]) : null;
}

const lengthOf = (el: HTMLElement) => el.textContent?.length ?? 0;

/** The text node a place in a sentence is in, and how far into it. */
export function domPoint(elements: readonly HTMLElement[], offset: number): [Text, number] | null {
  let left = Math.max(0, offset);
  let last: Text | null = null;
  for (const el of elements) {
    const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode() as Text | null; node; node = texts.nextNode() as Text | null) {
      if (left < node.length) return [node, left];
      left -= node.length;
      last = node;
    }
  }
  return last && [last, last.length];
}

/** The selection as places in the text, or null when no sentence is in it. */
export function pointsOf(range: SelectedRange, sentences: SentenceElements): { start: EbookPoint; end: EbookPoint; text: string } | null {
  const pieces = [...sentences]
    .flatMap(([sentence, elements]) => {
      let before = 0;
      return elements.map((el) => {
        const piece = { sentence, el, before, length: lengthOf(el) };
        before += piece.length;
        return piece;
      });
    })
    // Not in one of the page's other roots.
    .filter(({ el }) => el.isConnected);
  const around = document.createRange();
  /** Whether a place in the page is before (-1), in (0) or after (1) an element. */
  const compare = (el: HTMLElement, node: Node, offset: number) => {
    around.selectNodeContents(el);
    try {
      return around.comparePoint(node, offset);
    } catch {
      return null; // in another root
    }
  };
  const offsetIn = (el: HTMLElement, node: Node, offset: number) => {
    around.selectNodeContents(el);
    around.setEnd(node, offset);
    return around.toString().length;
  };
  let start: EbookPoint | null = null;
  let end: EbookPoint | null = null;
  const text: string[] = [];
  let inside = -1;
  // In a page of its own order: pieces are as they are in the page, mostly by number.
  for (const { sentence, el, before, length } of pieces) {
    const a = compare(el, range.startContainer, range.startOffset);
    const b = compare(el, range.endContainer, range.endOffset);
    if (a === null && b === null) continue;
    const from = a === 0 ? offsetIn(el, range.startContainer, range.startOffset) : a === 1 ? length : 0;
    const to = b === 0 ? offsetIn(el, range.endContainer, range.endOffset) : b === -1 ? 0 : length;
    if (from >= to) continue;
    const [first, last]: [EbookPoint, EbookPoint] = [[sentence, before + from], [sentence, before + to]];
    if (!start || isBefore(first, start)) start = first;
    if (!end || isBefore(end, last)) end = last;
    if (inside >= 0 && inside !== sentence) text.push(' ');
    text.push((el.textContent ?? '').slice(from, to));
    inside = sentence;
  }
  if (!start || !end) return null;
  const said = text.join('').replace(/\s+/g, ' ').trim();
  if (!said) return null;
  // Windows selects the space after a word along with it.
  const rawOf = (sentence: number) => sentences.get(sentence)!.map((el) => el.textContent ?? '').join('');
  const [first, last] = [rawOf(start[0]), rawOf(end[0])];
  const from = start[1] + first.slice(start[1]).search(/\S|$/);
  const to = last.slice(0, end[1]).trimEnd().length;
  return { start: from < first.length ? [start[0], from] : start, end: to ? [end[0], to] : end, text: said };
}

/** What `rects` take up together, of what can be seen in `view`; null when that is nothing. */
export function unionRect(rects: Iterable<DOMRect>, view: TextSelection['rect']): TextSelection['rect'] | null {
  const seen = [...rects].filter(
    (r) => r.height > 0 && r.width > 0 && r.bottom > view.top && r.top < view.bottom && r.right > view.left && r.left < view.right,
  );
  if (!seen.length) return null;
  const least = (of: (r: DOMRect) => number) => seen.reduce((value, r) => Math.min(value, of(r)), Infinity);
  const most = (of: (r: DOMRect) => number) => seen.reduce((value, r) => Math.max(value, of(r)), -Infinity);
  return {
    top: Math.max(view.top, least((r) => r.top)),
    bottom: Math.min(view.bottom, most((r) => r.bottom)),
    left: Math.max(view.left, least((r) => r.left)),
    right: Math.min(view.right, most((r) => r.right)),
  };
}

export function clearSelection(roots: readonly ShadowRoot[]): void {
  document.getSelection()?.removeAllRanges();
  for (const root of roots) (root as { getSelection?: () => Selection | null }).getSelection?.()?.removeAllRanges();
}
