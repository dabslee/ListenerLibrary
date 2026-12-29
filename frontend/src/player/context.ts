// Public interface of the app-wide player. PlayerProvider (PlayerProvider.tsx)
// implements it; pages only use usePlayer() / usePlayerTime().
//
// The <audio> element lives inside PlayerProvider, which wraps the router, so
// navigating between pages never interrupts playback.

import { createContext, useContext } from 'react';
import type { DeviceEntry, PlaybackState, PlaylistRef, Track } from '../api/types';
import type { PlayerEngine } from './engine';
import type { RepeatMode } from './logic';

/**
 * What the player needs to play something. A full Track from the API fits;
 * offline downloads and states restored from IndexedDB may only carry these.
 */
export type PlayableTrack = Pick<Track, 'id' | 'name' | 'artist' | 'type' | 'duration' | 'icon_url' | 'stream_url'> & {
  position?: number;
  /** Missing on a saved track. */
  transcript_status?: Track['transcript_status'];
  /**
   * When the server recorded `position` (epoch ms, server clock), if the API
   * says. Lets newest-wins decide between it and this device's saved
   * progress; without it the player falls back to heuristics.
   */
  position_recorded_at_ms?: number | null;
  /** False for a track someone shared. */
  is_owner?: boolean;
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
  /** playPlaylist: turn shuffle on and start with a random track. */
  shuffle?: boolean;
  /** playPlaylist: false loads it paused, for reading along; see followDevices. */
  autoplay?: boolean;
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
  /** Stop when the current track ends (instead of after some minutes). */
  stopAtEnd: boolean;
  setStopAtEnd(on: boolean): void;
}

export interface PlayerApi {
  // --- state ---
  currentTrack: PlayableTrack | null;
  playlist: PlaylistRef | null;
  /** Current play order (shuffled when shuffle is on); [] outside a playlist. */
  queue: PlayableTrack[];
  queueIndex: number;
  /** Tracks queued by hand on this device: they play next, before `queue` goes on. */
  upNext: PlayableTrack[];
  isPlaying: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  /** Remembered separately for music and for podcasts/audiobooks. */
  playbackRate: number;
  /** 0 to 1. */
  volume: number;
  muted: boolean;
  hasPrev: boolean;
  /** False for podcasts and books, which play in order. */
  canShuffle: boolean;
  /** The current track was queued by hand; `queue` goes on after `queueIndex`. */
  playingQueued: boolean;
  /** Everything was played, up to the end of the last track: starting again starts over. */
  ended: boolean;
  hasNext: boolean;
  /** Set while the state shown came from another device and this one hasn't taken over. */
  remoteDevice: RemoteDevice | null;
  /** The controls are for that device, not this one. */
  controlsRemote: boolean;
  /** The user's devices with the player open. */
  devices: DeviceEntry[];
  audioError: AudioErrorInfo | null;
  deviceId: string;
  deviceName: string;

  // --- playback actions ---
  /** Call before fetching something to play; the check it returns is false once something else was started. */
  claimStart(): () => boolean;
  playTrack(track: PlayableTrack, opts?: PlayOptions): void;
  /** If the track is the one in the player, play/pause it; false when it isn't. */
  toggleIfCurrent(trackId: number): boolean;
  playPlaylist(playlist: PlaylistRef, tracks: PlayableTrack[], startIndex?: number, opts?: PlayOptions): void;
  /**
   * What another device plays may take the place again of a playlist that was
   * loaded without autoplay. (Until then, or until it is played here, only
   * that device's place in the same playlist does.)
   */
  followDevices(): void;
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
  /** off -> all -> one -> off (music only). */
  cycleRepeat(): void;
  setPlaybackRate(rate: number): void;
  setVolume(volume: number): void;
  toggleMute(): void;

  // --- queue ---
  /**
   * Play this entry of `queue` (from `position`, if given) or, with 'upNext', of the hand-queued tracks now.
   * With `autoplay` false an entry of `queue` is only made ready.
   */
  jumpTo(index: number, list?: 'queue' | 'upNext', opts?: { position?: number; exactPosition?: boolean; autoplay?: boolean }): void;
  /** Queue a track right after the current one, or after the others queued by hand. */
  enqueue(track: PlayableTrack, where: 'next' | 'last'): void;
  /** Tell the player what is in a playlist now, in case it is playing it. */
  syncPlaylist(playlist: PlaylistRef, items: readonly PlayableTrack[]): void;
  /** Tell the player a track was edited. */
  syncTrack(track: PlayableTrack): void;
  /** Tracks were added to or removed from a playlist: if it is the one playing, so is its queue. */
  refreshPlaylist(playlistId: number): Promise<void>;
  /** Tell the player a track was deleted. */
  forgetTrack(trackId: number): void;
  /** The user may have lost access to tracks just now: forget those. */
  recheckAccess(): Promise<void>;
  removeFromUpNext(index: number): void;
  clearUpNext(): void;
  /** Mark a podcast episode or chapter as played (or not started). */
  markPlayed(track: PlayableTrack, played: boolean): void;

  /**
   * Best-known progress for a podcast: live/local position, else `fallback`
   * (the server value). Pass the server value's recorded_at when known.
   */
  getPodcastPosition(trackId: number, fallback: number, fallbackRecordedAtMs?: number | null): number;

  // --- devices ---
  /** Move what is playing to a device, this one included. */
  transferTo(deviceId: string): void;

  // --- misc ---
  setDeviceName(name: string): void;
  clearAudioError(): void;
}

/** The playback actions alone. All stable: the value never changes. */
export type PlayerActions = Pick<
  PlayerApi,
  | 'claimStart'
  | 'playTrack'
  | 'toggleIfCurrent'
  | 'playPlaylist'
  | 'followDevices'
  | 'loadPlaybackState'
  | 'play'
  | 'pause'
  | 'togglePlay'
  | 'seek'
  | 'skip'
  | 'next'
  | 'prev'
  | 'toggleShuffle'
  | 'cycleRepeat'
  | 'setPlaybackRate'
  | 'setVolume'
  | 'toggleMute'
  | 'jumpTo'
  | 'enqueue'
  | 'removeFromUpNext'
  | 'syncPlaylist'
  | 'syncTrack'
  | 'refreshPlaylist'
  | 'forgetTrack'
  | 'recheckAccess'
  | 'clearUpNext'
  | 'markPlayed'
>;

/** Fast-changing time info, split out so lists don't re-render 4x a second. */
export interface PlayerTime {
  position: number;
  /** Audio element duration when known, else the track's server duration. */
  duration: number;
}

/** The engine itself, only for shared sessions (sessions/). */
export const PlayerEngineContext = createContext<PlayerEngine | null>(null);
export const PlayerContext = createContext<PlayerApi | null>(null);
export const PlayerTimeContext = createContext<PlayerTime>({ position: 0, duration: 0 });
/**
 * The stable playback actions, for components that only start playback
 * (track rows): unlike usePlayer(), they don't re-render when state changes.
 */
export const PlayerActionsContext = createContext<PlayerActions | null>(null);
/** The sleep timer, split out because its countdown ticks every second. */
export const SleepTimerContext = createContext<SleepTimerApi | null>(null);

/** The user's own player, while a friend's shared session has taken its place (sessions/). */
export const OwnPlayerContext = createContext<{ player: PlayerApi; time: PlayerTime } | null>(null);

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

/** For how far the user is in something: not what a friend plays to them. */
export function useOwnPlayer(): PlayerApi {
  const player = usePlayer();
  return useContext(OwnPlayerContext)?.player ?? player;
}

export function useOwnPlayerTime(): PlayerTime {
  const time = usePlayerTime();
  return useContext(OwnPlayerContext)?.time ?? time;
}

/** The sleep timer and its countdown. Only the few components that show it should subscribe. */
export function useSleepTimerControls(): SleepTimerApi {
  const ctx = useContext(SleepTimerContext);
  if (!ctx) throw new Error('useSleepTimerControls must be used inside PlayerProvider');
  return ctx;
}
