import { describe, expect, it } from 'vitest';
import { resumeIndex } from '../player/logic';
import { dominantColor } from './coverColor';
import { formatAgo, formatLong } from './format';
import { countLabel, toTrackType } from './media';

describe('formatLong', () => {
  it('words a length', () => {
    expect([0, 45, 60, 725, 3600, 11520, null, Infinity].map(formatLong)).toEqual([
      '0 sec', '45 sec', '1 min', '12 min', '1 hr', '3 hr 12 min', '0 sec', '0 sec',
    ]);
    // Rounds up to the hour rather than "60 min".
    expect(formatLong(3599)).toBe('1 hr');
  });
});

describe('formatAgo', () => {
  it('words how long ago', () => {
    const now = Date.parse('2026-06-15T12:00:00Z');
    const ago = (minutes: number) => formatAgo(new Date(now - minutes * 60_000).toISOString(), now);
    expect([0, 5, 180, 26 * 60, 4 * 24 * 60].map(ago)).toEqual(['just now', '5 min ago', '3 hr ago', 'yesterday', '4 days ago']);
    expect(formatAgo(null, now)).toBe('');
  });
});

describe('media types', () => {
  it('counts in the words of the medium', () => {
    expect([countLabel(1, 'audiobook'), countLabel(3, 'podcast'), countLabel(2, 'mixed')]).toEqual(['1 chapter', '3 episodes', '2 tracks']);
  });
  it('treats an unknown type as a song', () => {
    expect([toTrackType('audiobook'), toTrackType('video'), toTrackType(undefined)]).toEqual(['audiobook', 'song', 'song']);
  });
});

describe('dominantColor', () => {
  const px = (r: number, g: number, b: number, a = 255) => [r, g, b, a];
  it('favors vivid pixels over a plain background', () => {
    expect(dominantColor([...px(255, 255, 255), ...px(255, 255, 255), ...px(200, 0, 0)])).toBe('rgb(200, 0, 0)');
  });
  it('has nothing to offer for gray or transparent images', () => {
    expect(dominantColor([...px(90, 90, 90), ...px(200, 0, 0, 0)])).toBeNull();
    expect(dominantColor([])).toBeNull();
  });
});

describe('resumeIndex', () => {
  const at = (last_played: string | null) => ({ last_played, duration: 100 });
  const items = [at('2026-01-01T00:00:00Z'), at('2026-01-02T00:00:00Z'), at(null)];
  it('goes to the track played last, or the one after it once finished', () => {
    expect(resumeIndex(items, () => 50)).toBe(1);
    expect(resumeIndex(items, (i) => (i < 2 ? 100 : 0))).toBe(2);
  });
  it('skips what was only marked as played, but not what is being listened to again', () => {
    const next = [at('2026-01-02T00:00:00Z'), at(null), at(null)];
    expect(resumeIndex(next, (i) => (i < 2 ? 100 : 0))).toBe(2);
    expect(resumeIndex(next, () => 100)).toBeNull();
    const again = [at('2026-01-09T00:00:00Z'), at('2026-01-02T00:00:00Z'), at('2026-01-03T00:00:00Z')];
    expect(resumeIndex(again, () => 100)).toBe(1);
  });
  it('is null when nothing was played, or all of it was', () => {
    expect(resumeIndex([at(null)], () => 0)).toBeNull();
    expect(resumeIndex(items.slice(0, 2), () => 100)).toBeNull();
  });
});
