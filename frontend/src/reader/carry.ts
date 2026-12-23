// Finds marked text again in another EPUB of the same book, for what was marked
// while this device didn't know that the book had been replaced. What the
// server already had, it has moved itself (player/booknotes.py).

import type { EbookContent, EbookPoint } from '../api/types';

/** Two EPUBs can have other quotes, dashes, spaces and soft hyphens in the same text. */
const letters = (text: string) => text.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** How many characters into `raw` its first `count` letters end. */
function offsetAfter(raw: string, count: number): number {
  let at = 0;
  let found = 0;
  for (const char of raw) {
    if (found >= count) break;
    found += letters(char).length;
    at += char.length;
  }
  return at;
}

export type FindText = (text: string, near: number) => { start: EbookPoint; end: EbookPoint } | null;

/** Of several places with the text, the one nearest to the sentence `near` is taken. */
export function textFinder(content: EbookContent): FindText {
  const raw: string[] = [];
  for (const { html } of content.documents) {
    const template = document.createElement('template');
    template.innerHTML = html;
    for (const el of template.content.querySelectorAll<HTMLElement>('[data-s]')) {
      const number = Number(el.dataset.s);
      raw[number] = (raw[number] ?? '') + (el.textContent ?? '');
    }
  }
  const starts: number[] = [];
  const parts: string[] = [];
  let length = 0;
  for (let i = 0; i < raw.length; i++) {
    const part = letters(raw[i] ?? '');
    starts.push(length);
    parts.push(part);
    length += part.length;
  }
  const all = parts.join('');
  /** The sentence that has the letter at `at`. */
  const sentenceAt = (at: number) => {
    let low = 0;
    let high = starts.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (starts[mid] <= at) low = mid + 1;
      else high = mid;
    }
    return low - 1;
  };

  return (text, near) => {
    const wanted = letters(text);
    if (!wanted) return null;
    let from = -1;
    let least = Infinity;
    for (let at = all.indexOf(wanted); at >= 0; at = all.indexOf(wanted, at + 1)) {
      const distance = Math.abs(sentenceAt(at) - near);
      if (distance >= least) break; // they only get further away
      least = distance;
      from = at;
    }
    if (from < 0) return null;
    const first = sentenceAt(from);
    const last = sentenceAt(from + wanted.length - 1);
    const before = from - starts[first];
    let start = offsetAfter(raw[first], before);
    start += /^[^\p{L}\p{N}]*/u.exec(raw[first].slice(start))![0].length;
    // The quote before it, and the full stop after it, when that was marked too.
    if (/^[^\p{L}\p{N}]/u.test(text.trim())) start -= /[^\p{L}\p{N}\s]*$/u.exec(raw[first].slice(0, start))![0].length;
    let end = offsetAfter(raw[last], from + wanted.length - starts[last]);
    if (/[^\p{L}\p{N}]$/u.test(text.trim())) end += /^[^\p{L}\p{N}\s]*/u.exec(raw[last].slice(end))![0].length;
    return { start: [first, start], end: [last, end] };
  };
}
