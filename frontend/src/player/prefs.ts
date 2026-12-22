// Playback preferences kept on this device: speed (one for music, one for
// podcasts and audiobooks), volume and repeat.

import { isSpoken } from '../lib/media';
import type { TrackType } from '../api/types';
import type { RepeatMode } from './logic';

const KEY = 'll-playback-prefs';

export interface PlaybackPrefs {
  musicRate: number;
  spokenRate: number;
  volume: number;
  muted: boolean;
  repeat: RepeatMode;
}

export const DEFAULT_PREFS: PlaybackPrefs = { musicRate: 1, spokenRate: 1, volume: 1, muted: false, repeat: 'off' };

export const MIN_RATE = 0.5;
export const MAX_RATE = 3;

const inRange = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === 'number' && value >= min && value <= max ? value : fallback;

/** The saved preferences; anything missing or invalid gets its default. */
export function loadPrefs(): PlaybackPrefs {
  let saved: Partial<PlaybackPrefs> = {};
  try {
    saved = (JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<PlaybackPrefs> | null) ?? {};
  } catch {
    /* storage unavailable or not JSON */
  }
  return {
    musicRate: inRange(saved.musicRate, MIN_RATE, MAX_RATE, DEFAULT_PREFS.musicRate),
    spokenRate: inRange(saved.spokenRate, MIN_RATE, MAX_RATE, DEFAULT_PREFS.spokenRate),
    volume: inRange(saved.volume, 0, 1, DEFAULT_PREFS.volume),
    muted: saved.muted === true,
    repeat: saved.repeat === 'all' || saved.repeat === 'one' ? saved.repeat : 'off',
  };
}

export function savePrefs(prefs: PlaybackPrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    /* private mode / storage disabled: kept for this page only */
  }
}

/** Which of the two speeds applies to a track. */
export function rateKey(type: TrackType | undefined): 'musicRate' | 'spokenRate' {
  return isSpoken(type) ? 'spokenRate' : 'musicRate';
}
