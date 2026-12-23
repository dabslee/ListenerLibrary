import { describe, expect, it } from 'vitest';
import type { EbookSync } from '../api/types';
import { bookClock, cueAt, secondsBetween } from './readalong';

const sync: EbookSync = {
  id: 1,
  waiting: [],
  tracks: [
    { track_id: 2, cues: [[3, 0], [4, 5]] },
    { track_id: 1, cues: [[0, 2], [1, 10], [3, 18]] },
  ],
};
const tracks = [{ id: 1, duration: 20 }, { id: 2, duration: 30 }, { id: 3, duration: 40 }];

it('finds the cue at a time', () => {
  const { cues } = sync.tracks[1];
  expect([0, 2, 9.9, 10, 99].map((t) => cueAt(cues, t))).toEqual([0, 0, 0, 1, 2]);
  expect(cueAt([], 1)).toBe(-1);
});

describe('the time that is left', () => {
  const clock = bookClock(sync, tracks);
  // Each sentence is as long as is read in 10 seconds.
  const before = Array.from({ length: 9 }, (_, i) => i * ((230 * 5.7) / 6));

  it('puts the tracks after each other, and has each sentence once', () => {
    expect(clock).toEqual({ sentences: [0, 1, 3, 4], times: [2, 10, 18, 25], end: 50 });
  });

  it('goes by the audio, at its speed', () => {
    expect(secondsBetween(clock, before, 0, 3, 1)).toBe(16);
    expect(secondsBetween(clock, before, 0, 3, 2)).toBe(8);
    expect(secondsBetween(clock, before, 0, 2, 1)).toBe(16);
    expect(secondsBetween(clock, before, 1, 5, 1)).toBe(40);
  });

  it('goes by how fast people read where there is no audio', () => {
    expect(secondsBetween(clock, before, 5, 8, 2)).toBeCloseTo(30);
    expect(secondsBetween(clock, before, 1, 7, 2)).toBeCloseTo(20 + 20);
    expect(secondsBetween(bookClock({ ...sync, tracks: [] }, tracks), before, 0, 2, 1)).toBeCloseTo(20);
  });
});
