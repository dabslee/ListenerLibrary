// The text of a book without its layout: for searching it, for how far into it
// a place is, and for its table of contents.

import type { EbookChapter, EbookContent, EbookDocument } from '../api/types';
import type { Place } from './types';

export interface BookText {
  /**
   * By number, as printed: entities decoded, white space collapsed and no soft
   * hyphens. So a place in one of these is not the offset of an EbookPoint,
   * which counts the characters of the page itself.
   */
  sentences: string[];
  /** How many characters come before each sentence. One longer than `sentences`: the last is the length of the book. */
  before: number[];
}

/** The index of the last number at or before `value`, or -1. `numbers` ascend. */
function lastAtOrBefore(numbers: ArrayLike<number>, value: number): number {
  let low = 0;
  let high = numbers.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (numbers[mid] <= value) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>' };
const texts = new WeakMap<EbookContent, BookText>();

/** Read once per book: it takes a moment. */
export function bookText(content: EbookContent): BookText {
  const known = texts.get(content);
  if (known) return known;
  const sentences: string[] = [];
  for (const { html } of content.documents) {
    // The tag holds nothing but text (player/epub.py), so no DOM is needed,
    // which would take seconds for a long book.
    const piece = /<x-s data-s="(\d+)"[^>]*>([^<]*)/g;
    let last = -1;
    let end = 0;
    for (let found = piece.exec(html); found; found = piece.exec(html)) {
      const number = Number(found[1]);
      const text = found[2];
      // In several pieces when part of it is in italics, say.
      if (sentences[number] === undefined) sentences[number] = text;
      else sentences[number] += (number === last && html.slice(end, found.index).includes('<br') ? ' ' : '') + text;
      last = number;
      end = piece.lastIndex;
    }
  }
  const before = [0];
  for (let n = 0; n < sentences.length; n++) {
    let text = sentences[n] ?? '';
    if (text.includes('&')) text = text.replace(/&(?:amp|lt|gt);/g, (entity) => ENTITIES[entity]);
    if (text.includes('\u00ad')) text = text.replace(/\u00ad/g, '');
    // Only where there is something to collapse: doing it anyway takes a second in a long book.
    if (/[^\S ]| {2}/.test(text)) text = text.replace(/\s+/g, ' ');
    sentences[n] = text.trim();
    before.push(before[n] + sentences[n].length);
  }
  const text = { sentences, before };
  texts.set(content, text);
  return text;
}

const lengthOf = ({ sentences, before }: BookText) => before[sentences.length];
/** Where a sentence starts; one that isn't in the book counts as the nearest that is. */
const startOf = ({ sentences, before }: BookText, sentence: number) => before[clamp(sentence, 0, Math.max(0, sentences.length - 1))];

/** Places are counted in locations, as on a Kindle: they are the same at any text size. */
export const LOCATION_CHARS = 150;
export function locationCount(text: BookText): number {
  return Math.max(1, Math.ceil(lengthOf(text) / LOCATION_CHARS));
}
/** 1 and up. */
export function locationOf(text: BookText, sentence: number): number {
  return Math.floor(startOf(text, sentence) / LOCATION_CHARS) + 1;
}
/** The first sentence that starts in the location; or the one it is in the middle of. */
export function sentenceAtLocation(text: BookText, location: number): number {
  const start = (clamp(Math.floor(location), 1, locationCount(text)) - 1) * LOCATION_CHARS;
  const { sentences, before } = text;
  const at = clamp(lastAtOrBefore(before, start), 0, Math.max(0, sentences.length - 1));
  return before[at] < start && at + 1 < sentences.length && before[at + 1] < start + LOCATION_CHARS ? at + 1 : at;
}
/** How far into the book a sentence is, 0 to 1. */
export function fractionOf(text: BookText, sentence: number): number {
  return lengthOf(text) ? startOf(text, sentence) / lengthOf(text) : 0;
}
export function sentenceAtFraction(text: BookText, fraction: number): number {
  // A little more, so that the fraction of a sentence leads back to it.
  const at = lastAtOrBefore(text.before, clamp(fraction, 0, 1) * lengthOf(text) + 1e-6);
  return clamp(at, 0, Math.max(0, text.sentences.length - 1));
}

/** The index of the document a sentence is in (the last document that starts at or before it and has sentences). */
export function documentOf(documents: readonly EbookDocument[], sentence: number): number {
  let low = 0;
  let high = documents.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (documents[mid].first <= sentence) low = mid + 1;
    else high = mid;
  }
  // Pictures have the number of the sentence after them.
  let at = low - 1;
  while (at > 0 && !documents[at].count) at--;
  return Math.max(0, at);
}
export const placeOf = (content: EbookContent, sentence: number): Place => ({ document: documentOf(content.documents, sentence), sentence });

const TITLE_CHARS = 60;

/** At most `limit` characters, up to the end of a word. */
export function shorten(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const space = cut.lastIndexOf(' ');
  return `${(space > limit / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.\u2013\u2014-]+$/, '')}…`;
}

const madeContents = new WeakMap<EbookContent, EbookChapter[]>();

/** The table of contents; for a book without one, made from its documents' first headings or sentences. */
export function chaptersOf(content: EbookContent): EbookChapter[] {
  if (content.contents?.length) return content.contents;
  let chapters = madeContents.get(content);
  if (!chapters) {
    const { sentences } = bookText(content);
    chapters = content.documents.flatMap(({ first, count }, document) =>
      count ? [{ title: shorten(sentences[first] ?? '', TITLE_CHARS), level: 0, document, sentence: first }] : [],
    );
    madeContents.set(content, chapters);
  }
  return chapters;
}

const inOrder = new WeakMap<readonly EbookChapter[], number[]>();

/** The index in `chapters` of the one a place is in, or -1 before the first. */
export function chapterAt(chapters: readonly EbookChapter[], place: Place): number {
  // A table of contents can list its lines in another order than the book's.
  let order = inOrder.get(chapters);
  if (!order) {
    order = chapters.map((_, i) => i).sort((a, b) => chapters[a].document - chapters[b].document || chapters[a].sentence - chapters[b].sentence || a - b);
    inOrder.set(chapters, order);
  }
  let low = 0;
  let high = order.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    const { document, sentence } = chapters[order[mid]];
    if (document < place.document || (document === place.document && sentence <= place.sentence)) low = mid + 1;
    else high = mid;
  }
  return low ? order[low - 1] : -1;
}

/** What a list says of a place in the book: its chapter ('' before the first) and location. */
export function describePlace(content: EbookContent, sentence: number): { chapter: string; location: number } {
  const chapters = chaptersOf(content);
  return { chapter: chapters[chapterAt(chapters, placeOf(content, sentence))]?.title ?? '', location: locationOf(bookText(content), sentence) };
}

/** For comparing what is typed with what is printed. */
export const plain = (text: string) =>
  text.replace(/\u00ad/g, '').replace(/[\u2018\u2019\u02bc]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, ' ');

export interface BookMatch {
  sentence: number;
  /** The match, with some of the text around it. */
  before: string;
  match: string;
  after: string;
}

/**
 * plain() and in small letters, of text whose white space is collapsed already
 * (bookText). As long as the text, so that a place in one is the same in the other.
 */
const fold = (text: string) =>
  text
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u0130/g, 'i')
    .toLowerCase()
    .replace(/\u03c2/g, '\u03c3');

interface Searchable {
  /** The sentences in one text, as printed. */
  printed: string;
  folded: string;
  /** Where each sentence starts in it. */
  starts: number[];
}
const searchables = new WeakMap<BookText, Searchable>();

function searchable(text: BookText): Searchable {
  let ready = searchables.get(text);
  if (!ready) {
    const starts: number[] = [];
    const parts: string[] = [];
    let length = 0;
    for (const sentence of text.sentences) {
      starts.push(length);
      // Chinese and Japanese have no space after a sentence.
      const part = /[\u3002\uff01\uff1f\u300d\u300f\uff09]$/.test(sentence) ? sentence : `${sentence} `;
      parts.push(part);
      length += part.length;
    }
    const printed = parts.join('');
    ready = { printed, folded: fold(printed), starts };
    searchables.set(text, ready);
  }
  return ready;
}

/** Counting stops here: "the" is in a long book 100,000 times. */
export const MOST_MATCHES = 5000;
const AROUND = 40;

/** Up to a word's end within the `AROUND` characters before or after a match. */
function around(printed: string, start: number, end: number): Pick<BookMatch, 'before' | 'after'> {
  const from = Math.max(0, start - AROUND);
  const to = Math.min(printed.length, end + AROUND);
  let before = printed.slice(from, start);
  let after = printed.slice(end, to);
  if (from > 0) before = `…${/\s/.test(before) && !/\s/.test(printed[from - 1]) ? before.replace(/^\S*\s/, '') : before.trimStart()}`;
  if (to < printed.length) after = `${/\s/.test(after) && !/\s/.test(printed[to]) ? after.replace(/\s\S*$/, '') : after.trimEnd()}…`;
  else after = after.trimEnd();
  return { before, after };
}

/**
 * Where `query` is in the book (any capitals, straight or curly quotes), also
 * across sentences. `total` counts those beyond `limit`, up to MOST_MATCHES.
 */
export function searchBook(text: BookText, query: string, limit = 200): { matches: BookMatch[]; total: number } {
  const wanted = fold(plain(query)).trim();
  const matches: BookMatch[] = [];
  let total = 0;
  if (!wanted) return { matches, total };
  const { printed, folded, starts } = searchable(text);
  for (let at = folded.indexOf(wanted); at >= 0 && total < MOST_MATCHES; at = folded.indexOf(wanted, at + wanted.length)) {
    total++;
    if (matches.length >= limit) continue;
    const end = at + wanted.length;
    matches.push({ sentence: lastAtOrBefore(starts, at), match: printed.slice(at, end), ...around(printed, at, end) });
  }
  return { matches, total };
}
