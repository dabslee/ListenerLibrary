// Public interface of the app-wide player. PlayerProvider (PlayerProvider.tsx)
// implements it; pages only use usePlayer() / usePlayerTime().
//
// The <audio> element lives inside PlayerProvider, which wraps the router, so
// navigating between pages never interrupts playback.

import { createContext, useContext } from 'react';
import type { PlaybackState, PlaylistRef, Track } from '../api/types';

/**
 * What the player needs to play something. A full Track from the API fits;
 * offline downloads and states restored from IndexedDB may only carry these.
 */
export type PlayableTrack = Pick<Track, 'id' | 'name' | 'artist' | 'type' | 'duration' | 'icon_url' | 'stream_url'> & {
  position?: number;
};

export interface PlayOptions {
  /**
   * Start exactly at `position` (or the track's `position`), ignoring any
   * fresher locally-saved podcast progress. Used for deliberate seeks, such
   * as a transcript search hit.
   */
  exactPosition?: boolean;
  /** Override the start position (seconds). */
  position?: number;
}

export interface RemoteDevice {
  deviceId: string;
  name: string;
  /** The other device is currently playing (as of its last report). */
  isPlaying: boolean;
}

export interface SleepTimerState {
  /** Epoch ms when playback stops; null when no timer. */
  endsAt: number | null;
  paused: boolean;
  /** ms left (frozen while paused); 0 when no timer. */
  remainingMs: number;
}

export interface AudioErrorInfo {
  /** Multi-line diagnostic dump (as the old audio-error modal showed). */
  details: string;
}

export interface PlayerApi {
  // --- state ---
  currentTrack: PlayableTrack | null;
  playlist: PlaylistRef | null;
  /** Current play order (shuffled when shuffle is on); [] outside a playlist. */
  queue: PlayableTrack[];
  queueIndex: number;
  isPlaying: boolean;
  shuffle: boolean;
  playbackRate: number;
  hasPrev: boolean;
  hasNext: boolean;
  /** Set while the state shown came from another device and this one hasn't taken over. */
  remoteDevice: RemoteDevice | null;
  sleepTimer: SleepTimerState;
  audioError: AudioErrorInfo | null;
  deviceId: string;
  deviceName: string;

  // --- playback actions ---
  playTrack(track: PlayableTrack, opts?: PlayOptions): void;
  playPlaylist(playlist: PlaylistRef, tracks: PlayableTrack[], startIndex?: number, opts?: PlayOptions): void;
  /** Load a server state (e.g. a bookmark). Autoplays by default. */
  loadPlaybackState(state: PlaybackState, opts?: { autoplay?: boolean }): void;
  play(): void;
  pause(): void;
  togglePlay(): void;
  seek(seconds: number): void;
  /** Relative seek, e.g. skip(-15). */
  skip(deltaSeconds: number): void;
  next(): void;
  prev(): void;
  toggleShuffle(): void;
  setPlaybackRate(rate: number): void;

  /** Best-known progress for a podcast: live/local position, else `fallback` (the server value). */
  getPodcastPosition(trackId: number, fallback: number): number;

  // --- sleep timer ---
  startSleepTimer(minutes: number): void;
  cancelSleepTimer(): void;
  toggleSleepTimerPause(): void;

  // --- misc ---
  setDeviceName(name: string): void;
  clearAudioError(): void;
}

/** Fast-changing time info, split out so lists don't re-render 4x a second. */
export interface PlayerTime {
  position: number;
  /** Audio element duration when known, else the track's server duration. */
  duration: number;
}

export const PlayerContext = createContext<PlayerApi | null>(null);
export const PlayerTimeContext = createContext<PlayerTime>({ position: 0, duration: 0 });

export function usePlayer(): PlayerApi {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer must be used inside PlayerProvider');
  return ctx;
}

export function usePlayerTime(): PlayerTime {
  return useContext(PlayerTimeContext);
}
