// Between the time in a track and the place in the book (BookView).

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

/**
 * The sentence being read at `time`. Before the first one (an intro) it is
 * the first; -1 when the track isn't lined up.
 */
export function sentenceAt(cues: readonly EbookCue[] | undefined, time: number): number {
  if (!cues?.length) return -1;
  return cues[Math.max(0, lastAtOrBefore(cues, time, (cue) => cue[1]))][0];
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

export function countStatuses(ebook: Ebook): Record<EbookTrackStatus, number> {
  const counts = { ready: 0, unmatched: 0, aligning: 0, waiting: 0, missing: 0 };
  for (const { status } of ebook.tracks) counts[status]++;
  return counts;
}
