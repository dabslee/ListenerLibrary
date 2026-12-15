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
  /**
   * When the server recorded `position` (epoch ms, server clock), if the API
   * says. Lets newest-wins decide between it and this device's saved
   * progress; without it the player falls back to heuristics.
   */
  position_recorded_at_ms?: number | null;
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

export interface SleepTimerApi {
  state: SleepTimerState;
  start(minutes: number): void;
  cancel(): void;
  togglePause(): void;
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

  /**
   * Best-known progress for a podcast: live/local position, else `fallback`
   * (the server value). Pass the server value's recorded_at when known.
   */
  getPodcastPosition(trackId: number, fallback: number, fallbackRecordedAtMs?: number | null): number;

  // --- sleep timer (stable; the countdown itself is in useSleepTimerControls()) ---
  startSleepTimer(minutes: number): void;
  cancelSleepTimer(): void;
  toggleSleepTimerPause(): void;

  // --- misc ---
  setDeviceName(name: string): void;
  clearAudioError(): void;
}

/** The playback actions alone. All stable: the value never changes. */
export type PlayerActions = Pick<
  PlayerApi,
  | 'playTrack'
  | 'playPlaylist'
  | 'loadPlaybackState'
  | 'play'
  | 'pause'
  | 'togglePlay'
  | 'seek'
  | 'skip'
  | 'next'
  | 'prev'
  | 'toggleShuffle'
  | 'setPlaybackRate'
>;

/** Fast-changing time info, split out so lists don't re-render 4x a second. */
export interface PlayerTime {
  position: number;
  /** Audio element duration when known, else the track's server duration. */
  duration: number;
}

export const PlayerContext = createContext<PlayerApi | null>(null);
export const PlayerTimeContext = createContext<PlayerTime>({ position: 0, duration: 0 });
/**
 * The stable playback actions, for components that only start playback
 * (track rows): unlike usePlayer(), they don't re-render when state changes.
 */
export const PlayerActionsContext = createContext<PlayerActions | null>(null);
/** The sleep timer, split out because its countdown ticks every second. */
export const SleepTimerContext = createContext<SleepTimerApi | null>(null);

export function usePlayer(): PlayerApi {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer must be used inside PlayerProvider');
  return ctx;
}

/** Stable playback actions; using these doesn't subscribe to player state. */
export function usePlayerActions(): PlayerActions {
  const ctx = useContext(PlayerActionsContext);
  if (!ctx) throw new Error('usePlayerActions must be used inside PlayerProvider');
  return ctx;
}

export function usePlayerTime(): PlayerTime {
  return useContext(PlayerTimeContext);
}

/** The sleep timer and its countdown. Only the few components that show it should subscribe. */
export function useSleepTimerControls(): SleepTimerApi {
  const ctx = useContext(SleepTimerContext);
  if (!ctx) throw new Error('useSleepTimerControls must be used inside PlayerProvider');
  return ctx;
}
