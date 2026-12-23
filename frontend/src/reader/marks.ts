// Paints the reader's highlights in the text: the sentences' <x-s> elements get
// <x-h data-h="annotation id" data-color> around the parts that are marked.

import type { EbookAnnotation, EbookPoint } from '../api/types';
import type { SentenceElements } from '../player/bookPage';

export interface Mark {
  from: number;
  to: number;
  annotation: EbookAnnotation;
  /** The highlight goes on in the next sentence. */
  goesOn: boolean;
}

/** Whether `a` comes before `b` in the book. */
export const isBefore = (a: EbookPoint, b: EbookPoint) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);

/** What is marked in a sentence of `length` characters, in order. Where two highlights overlap, the newest shows. */
export function marksIn(sentence: number, length: number, annotations: readonly EbookAnnotation[]): Mark[] {
  let marks: Mark[] = [];
  const here = annotations.filter((a) => a.kind === 'highlight' && a.start[0] <= sentence && a.end[0] >= sentence);
  here.sort((a, b) => a.created_at_ms - b.created_at_ms);
  for (const annotation of here) {
    const from = annotation.start[0] === sentence ? Math.max(0, annotation.start[1]) : 0;
    const to = annotation.end[0] === sentence ? Math.min(length, annotation.end[1]) : length;
    if (from >= to) continue;
    marks = marks.flatMap((m) => [
      ...(m.from < from ? [{ ...m, to: Math.min(m.to, from), goesOn: m.goesOn && m.to <= from }] : []),
      ...(m.to > to ? [{ ...m, from: Math.max(m.from, to) }] : []),
    ]);
    marks.push({ from, to, annotation, goesOn: to === length && isBefore([sentence + 1, 0], annotation.end) });
  }
  return marks.sort((a, b) => a.from - b.from);
}

const signature = (marks: readonly Mark[]) =>
  marks.map(({ from, to, goesOn, annotation: { id, color, note } }) => `${from}-${to}${goesOn ? '+' : ''} ${id} ${color} ${note ? 1 : 0}`).join('|');

/** What is painted in an element, to leave alone what doesn't change: the text may be selected. */
const painted = new WeakMap<HTMLElement, string>();

function paint(el: HTMLElement, text: string, marks: readonly Mark[], isLast: boolean): void {
  const wanted = signature(marks);
  if ((painted.get(el) ?? '') === wanted) return;
  painted.set(el, wanted);
  const pieces: Array<string | HTMLElement> = [];
  let at = 0;
  for (const { from, to, annotation, goesOn } of marks) {
    if (from > at) pieces.push(text.slice(at, from));
    const mark = document.createElement('x-h');
    mark.dataset.h = annotation.id;
    mark.dataset.color = annotation.color;
    mark.setAttribute('role', 'button');
    mark.tabIndex = -1;
    if (annotation.note) {
      mark.dataset.note = '';
      mark.setAttribute('aria-description', annotation.note);
    }
    if (goesOn && isLast) mark.dataset.on = '';
    mark.textContent = text.slice(from, to);
    pieces.push(mark);
    at = to;
  }
  if (at < text.length) pieces.push(text.slice(at));
  el.replaceChildren(...pieces);
}

/** Show `annotations` in the sentences, instead of those that were there. */
export function paintMarks(sentences: SentenceElements, annotations: readonly EbookAnnotation[]): void {
  let [first, last] = [Infinity, -Infinity];
  for (const number of sentences.keys()) {
    first = Math.min(first, number);
    last = Math.max(last, number);
  }
  const near = annotations.filter((a) => a.kind === 'highlight' && a.start[0] <= last && a.end[0] >= first);
  for (const [number, elements] of sentences) {
    const here = near.filter((a) => a.start[0] <= number && a.end[0] >= number);
    if (!here.length && !elements.some((el) => painted.get(el))) continue;
    const texts = elements.map((el) => el.textContent ?? '');
    const marks = marksIn(number, texts.reduce((total, text) => total + text.length, 0), here);
    let start = 0;
    elements.forEach((el, i) => {
      const end = start + texts[i].length;
      const inside = marks
        .filter((m) => m.from < end && m.to > start)
        .map((m) => ({ ...m, from: Math.max(m.from, start) - start, to: Math.min(m.to, end) - start }));
      paint(el, texts[i], inside, i === elements.length - 1);
      start = end;
    });
  }
}
