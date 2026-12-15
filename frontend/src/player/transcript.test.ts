import { describe, expect, it } from 'vitest';
import { activeSegmentIndex, matchesTerm, splitHighlight } from './transcript';

const segments = [
  { start: 0, end: 2, text: 'Hello there' },
  { start: 3, end: 5, text: 'General Kenobi' },
  { start: 5, end: 8, text: 'You are a bold one' },
];

describe('activeSegmentIndex', () => {
  it('finds the segment containing the time', () => {
    expect(activeSegmentIndex(segments, 1)).toBe(0);
    expect(activeSegmentIndex(segments, 4)).toBe(1);
    expect(activeSegmentIndex(segments, 7)).toBe(2);
  });

  it('prefers the first segment on a shared boundary', () => {
    expect(activeSegmentIndex(segments, 5)).toBe(1);
  });

  it('keeps the last started segment in gaps and after the end', () => {
    expect(activeSegmentIndex(segments, 2.5)).toBe(0);
    expect(activeSegmentIndex(segments, 99)).toBe(2);
  });

  it('is -1 before the first segment or without segments', () => {
    expect(activeSegmentIndex([{ start: 1, end: 2, text: 'x' }], 0.5)).toBe(-1);
    expect(activeSegmentIndex([], 3)).toBe(-1);
  });
});

describe('search helpers', () => {
  it('matches case-insensitively', () => {
    expect(matchesTerm('General Kenobi', 'kenobi')).toBe(true);
    expect(matchesTerm('General Kenobi', 'grievous')).toBe(false);
    expect(matchesTerm('anything', '')).toBe(false);
  });

  it('splits text around matches, keeping original casing', () => {
    expect(splitHighlight('Bold one, BOLD two', 'bold')).toEqual([
      { text: 'Bold', match: true },
      { text: ' one, ', match: false },
      { text: 'BOLD', match: true },
      { text: ' two', match: false },
    ]);
  });

  it('treats regex characters in the term literally', () => {
    expect(splitHighlight('cost (approx.) $5', '(approx.)')).toEqual([
      { text: 'cost ', match: false },
      { text: '(approx.)', match: true },
      { text: ' $5', match: false },
    ]);
  });

  it('returns the whole text without a term', () => {
    expect(splitHighlight('Hello', '')).toEqual([{ text: 'Hello', match: false }]);
  });
});
