import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_PREFS, loadPrefs, savePrefs } from './prefs';

describe('playback preferences', () => {
  beforeEach(() => localStorage.clear());

  it('round-trips', () => {
    const prefs = { musicRate: 1, spokenRate: 1.75, volume: 0.4, muted: true, repeat: 'all' as const };
    savePrefs(prefs);
    expect(loadPrefs()).toEqual(prefs);
  });

  it('replaces anything invalid with its default', () => {
    localStorage.setItem('ll-playback-prefs', '{"spokenRate": 40, "volume": "loud", "repeat": "some"}');
    expect(loadPrefs()).toEqual(DEFAULT_PREFS);
    localStorage.setItem('ll-playback-prefs', 'not json');
    expect(loadPrefs()).toEqual(DEFAULT_PREFS);
    localStorage.setItem('ll-playback-prefs', 'null');
    expect(loadPrefs()).toEqual(DEFAULT_PREFS);
  });
});
