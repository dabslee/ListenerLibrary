// Between the time in a track and the place in the book (BookView, the e-reader).

import type { Ebook, EbookCue, EbookDocument, EbookSync, EbookTrackStatus } from '../api/types';

/** The index of the last item at or before `value`, or -1. `items` ascend. */
function lastAtOrBefore<T>(items: readonly T[], value: number, of: (item: T) => number): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (of(items[mid]) <= value) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

/** The index of the cue of the sentence being read at `time`; that of the first before it, and -1 without any. */
export const cueAt = (cues: readonly EbookCue[], time: number): number =>
  cues.length ? Math.max(0, lastAtOrBefore(cues, time, (cue) => cue[1])) : -1;

/**
 * The sentence being read at `time`. Before the first one (an intro) it is
 * the first; -1 when the track isn't lined up.
 */
export function sentenceAt(cues: readonly EbookCue[] | undefined, time: number): number {
  return cues?.length ? cues[cueAt(cues, time)][0] : -1;
}

export interface SentencePlace {
  trackId: number;
  start: number;
}

/** Where each sentence is read. One that two tracks have (they overlap) is the first's. */
export function sentencePlaces(sync: EbookSync): Map<number, SentencePlace> {
  const places = new Map<number, SentencePlace>();
  for (const { track_id, cues } of sync.tracks) {
    for (const [sentence, start] of cues) {
      if (!places.has(sentence)) places.set(sentence, { trackId: track_id, start });
    }
  }
  return places;
}

/**
 * The pages of the book a track reads from: from its first sentence's to its
 * last one's, and pages without text (a picture) just before them.
 */
export function pagesOf(documents: readonly EbookDocument[], cues: readonly EbookCue[]): EbookDocument[] {
  if (!cues.length) return [];
  const pageOf = (sentence: number) => documents.findIndex((d) => sentence >= d.first && sentence < d.first + d.count);
  let from = pageOf(cues[0][0]);
  const to = pageOf(cues[cues.length - 1][0]);
  if (from < 0 || to < from) return [];
  while (from > 0 && !documents[from - 1].count) from--;
  return documents.slice(from, to + 1);
}

/** When the sentences are read, with all tracks after each other. Those that no cue is for are left out. */
export interface BookClock {
  sentences: number[];
  /** Seconds from the start of the first track. */
  times: number[];
  /** When the last track with cues is over. */
  end: number;
}

/** `tracks`: all of them, in the order they are played in. */
export function bookClock(sync: EbookSync, tracks: ReadonlyArray<{ id: number; duration: number }>): BookClock {
  const cuesOf = new Map(sync.tracks.map((t) => [t.track_id, t.cues]));
  const clock: BookClock = { sentences: [], times: [], end: 0 };
  let start = 0;
  let last = -1;
  for (const { id, duration } of tracks) {
    const cues = cuesOf.get(id) ?? [];
    for (const [sentence, time] of cues) {
      if (sentence <= last) continue; // where two tracks overlap
      clock.sentences.push(sentence);
      clock.times.push(start + time);
      last = sentence;
    }
    start += duration || 0;
    if (cues.length) clock.end = start;
  }
  return clock;
}

/** Characters a second at 230 words a minute, with the space after each word. */
const READING_SPEED = (230 * 5.7) / 60;

/**
 * How long the sentences from `from` up to `to` take: to listen to at `rate`,
 * and to read what there is no audio of. `before` counts the characters before
 * each (BookText).
 */
export function secondsBetween(clock: BookClock, before: readonly number[], from: number, to: number, rate: number): number {
  const { sentences, times, end } = clock;
  const charsBefore = (sentence: number) => before[Math.min(Math.max(0, sentence), before.length - 1)] ?? 0;
  const toRead = (a: number, b: number) => Math.max(0, charsBefore(b) - charsBefore(a)) / READING_SPEED;
  const last = sentences[sentences.length - 1];
  if (last === undefined || from > last) return toRead(from, to);
  const timeOf = (sentence: number) => times[lastAtOrBefore(sentences, sentence - 1, (n) => n) + 1] ?? end;
  const toHear = Math.max(0, timeOf(to) - timeOf(from)) / (rate || 1);
  return to > last + 1 ? toHear + toRead(last + 1, to) : toHear;
}

export function countStatuses(ebook: Ebook): Record<EbookTrackStatus, number> {
  const counts = { ready: 0, unmatched: 0, aligning: 0, waiting: 0, missing: 0 };
  for (const { status } of ebook.tracks) counts[status]++;
  return counts;
}
