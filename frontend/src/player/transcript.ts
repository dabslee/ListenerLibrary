// Transcript panel helpers for the full-screen player (FocusPlayerPage).

import type { TranscriptSegment } from '../api/types';

/**
 * The segment to highlight at `time`: the first one containing it, else
 * (in a gap between segments) the most recent one that has started.
 */
export function activeSegmentIndex(segments: readonly TranscriptSegment[], time: number): number {
  let active = -1;
  for (let i = 0; i < segments.length; i++) {
    if (time >= segments[i].start && time <= segments[i].end) return i;
    if (time >= segments[i].start) active = i;
  }
  return active;
}

/** Search terms are matched case-insensitively; `term` is already lower-cased. */
export function matchesTerm(text: string, term: string): boolean {
  return !!term && text.toLowerCase().includes(term);
}

/** Split `text` into plain and matching parts (original casing kept) for highlighting. */
export function splitHighlight(text: string, term: string): Array<{ text: string; match: boolean }> {
  if (!term) return [{ text, match: false }];
  const regex = new RegExp(`(${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  return text
    .split(regex)
    .filter((part) => part !== '')
    .map((part) => ({ text: part, match: part.toLowerCase() === term }));
}
