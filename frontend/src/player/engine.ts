// The player itself: owns the app's single <audio> element, the play queue,
// local-first persistence and cross-device sync. Port of static/js/player.js
// plus the sync rules in docs/react-port.md ("Client rules").
//
// PlayerProvider creates one engine, attaches it to the <audio> element it
// renders, and mirrors the engine's snapshots into React context. The engine
// keeps its mutable state in plain fields so event handlers and timers
// always see the latest values.

import { ApiError } from '../api/client';
import { getPlayback, getPlaylist, getTrackAccess, postPlayback, sendDeviceCommand } from '../api/endpoints';
import type { DeviceCommand, DeviceEntry, DeviceOrder, PlaybackResponse, PlaybackState, PlaybackUpdate, PlaybackUpdateResponse, PlaylistRef, SharedState } from '../api/types';
import type { ToastKind } from '../components/Toasts';
import { shuffleArray } from '../lib/format';
import { isSpoken } from '../lib/media';
import type { AudioErrorInfo, PlayableTrack, PlayerActions, PlayerTime, PlayOptions, RemoteDevice } from './context';
import { TAB_ID, getDeviceId, getDeviceName, setDeviceName as saveDeviceName } from './device';
import * as L from './logic';
import {
  keepMediaHandlers, refreshMediaHandlers, renewMediaHandlers, setMediaHandlers, updateMediaMetadata,
} from './mediaSession';
import { loadPrefs, rateKey, savePrefs, type PlaybackPrefs } from './prefs';
import * as S from './sync';
import { setPlayingTitle } from '../lib/pageTitle';

export interface EngineSnapshot {
  track: PlayableTrack | null;
  playlist: PlaylistRef | null;
  queue: PlayableTrack[];
  index: number;
  upNext: PlayableTrack[];
  /** The current track was queued by hand: `index` stays at the playlist track to go on from. */
  playingQueued: boolean;
  /** Everything was played: the current track is at its end, with nothing after it. */
  ended: boolean;
  shuffle: boolean;
  repeat: L.RepeatMode;
  isPlaying: boolean;
  playbackRate: number;
  volume: number;
  muted: boolean;
  /** Sleep timer set to "end of track": stop instead of going on. */
  stopAtEnd: boolean;
  remoteDevice: RemoteDevice | null;
  /** The user's devices with the player open, this one among them. */
  devices: DeviceEntry[];
  audioError: AudioErrorInfo | null;
  deviceName: string;
  /** Bumped whenever getPodcastPosition() may answer differently for a track other than the live one. */
  positionsVersion: number;
}

const hasEnded = (position: number, duration: number) => L.restartIfEnded(position, duration) !== position;

type Toast = (message: string, kind?: ToastKind) => void;

/**
 * A start position waiting for the element to be ready. 'afterPlay': set
 * once play() settles (seeking right after the play() promise resolves is
 * the most reliable way to land on it). 'onReady': no autoplay, set on
 * 'canplay'.
 */
interface PendingStart {
  position: number;
  mode: 'afterPlay' | 'onReady';
}

interface PersistOptions {
  /** Report this position instead of the element's (e.g. the end, for a finished podcast). */
  position?: number;
  isPlaying?: boolean;
  keepalive?: boolean;
  /** Report this capture (taken earlier) instead of capturing now. */
  capture?: S.Capture;
  /** Heartbeats: recorded_at of the stored state read just before (see S.StateUpdate). */
  seenRecordedAtMs?: number;
}

/** How long to wait before asking again for a playlist that couldn't be loaded. */
const QUEUE_RETRY_MS = 15_000;

/** "Previous" restarts a song instead once it has played this long. */
const RESTART_SONG_AFTER_SECONDS = 3;

const deviceLabel = (state: PlaybackState) => state.device_name || 'another device';

/** A player that waits for data this long counts as paused in a shared session. */
const STALLED_MS = 1000;
/** After telling another device something: when to look what it did. */
const AFTER_COMMAND_MS = [600, 1500, 3000, 5000];
/** A device that doesn't play what it was handed within this long couldn't. */
const HANDOVER_MS = 9000;
/** One told to play reports within this long, if it is awake. */
const PLAY_REPORT_MS = 7000;
/** How many of the tracks to come its guests see, of each kind (QUEUE_KEPT in shared_sessions.py). */
const SHARED_QUEUE = 100;

type GuestKeys = Pick<PlayerActions, 'togglePlay' | 'skip'>;

export class PlayerEngine {
  readonly deviceId = getDeviceId();
  private prefs = loadPrefs();

  private snap: EngineSnapshot = {
    track: null,
    playlist: null,
    queue: L.EMPTY_QUEUE.queue,
    index: -1,
    upNext: [],
    playingQueued: false,
    ended: false,
    shuffle: false,
    repeat: this.prefs.repeat,
    isPlaying: false,
    playbackRate: this.prefs.musicRate,
    volume: this.prefs.volume,
    muted: this.prefs.muted,
    stopAtEnd: false,
    remoteDevice: null,
    devices: [],
    audioError: null,
    deviceName: getDeviceName(),
    positionsVersion: 0,
  };
  private time: PlayerTime = { position: 0, duration: 0 };
  private onSnapshot: ((s: EngineSnapshot) => void) | null = null;
  private onTime: ((t: PlayerTime) => void) | null = null;
  private toast: Toast = () => {};

  private audio: HTMLAudioElement | null = null;
  private tabs: BroadcastChannel | null = null;
  private userId: string | null = null;
  private q: L.Queue = L.EMPTY_QUEUE;
  /** See claimStart. */
  private startClaim = 0;
  /** Set while doing what another device said: that is for this player. */
  private obeying = false;
  /** The device that was paused from here, so that "play" is for it again. */
  private pausedThere: string | null = null;
  private playTimer: ReturnType<typeof setTimeout> | null = null;
  /** The shown device that last left the list, and when. */
  private gone: { deviceId: string; atMs: number } | null = null;
  private lookTimers: ReturnType<typeof setTimeout>[] = [];
  private handoverTimer: ReturnType<typeof setTimeout> | null = null;
  /** Set while another player has the sound (suspend). */
  private onSleep: (() => void) | null = null;
  /** What the keyboard is for meanwhile. */
  private guestKeys: GuestKeys | null = null;
  /** Since when the element waits for data; 0: it doesn't. */
  private waitingSince = 0;
  /** A playlist was loaded without playing it: another device's doesn't replace it (followDevices). */
  private staysHere = false;
  /** When to ask again for the playlist's tracks, after that failed; 0: no need. */
  private queueRetryAt = 0;
  /** What played when the page closed was queued by hand: the track of its playlist to go on from. */
  private waitingHint: { trackId: number; playlistId: number; waiting: number } | null = null;
  /**
   * Podcast positions captured on this device (live playback, unsynced
   * offline progress) or adopted from another device: usually fresher than
   * what pages were rendered with (see L.pickPodcastPosition for when not).
   */
  private overrides = new Map<number, L.PositionOverride>();
  /** recorded_at of the newest state seen from another device: synced overrides older than it may be stale. */
  private otherDeviceActivityMs = 0;
  private pending: PendingStart | null = null;
  /** Set while another device is playing what we show: its position ticks locally. */
  private remoteBase: L.RemoteBase | null = null;
  /** This device's clock against the server's, so recorded_at compares across devices. */
  private clock: L.ClockEstimate | null = null;

  // --- sync bookkeeping (epoch ms) ---
  private lastOwnMs = 0;
  private lastAdoptedMs = 0;
  private lastPostMs = 0;
  private lastPollAt = 0;
  private lastActionAt = 0;
  private activeUntil = 0;
  private postsInFlight = 0;
  private pollInFlight = false;
  private postTimer: ReturnType<typeof setTimeout> | null = null;
  private restoring = false;
  private replaying = false;
  /** A report failed: replay unsynced records once requests succeed again. */
  private replayPending = false;
  /** When a replay last left records queued (retries are spaced by REPLAY_RETRY_MS). */
  private lastReplayAt = 0;
  /**
   * The server answered a sync request with 401: the session expired (or
   * was logged out elsewhere). Sync requests don't log the app out (they
   * are quiet401, so playback carries on), but heartbeats and polls stop
   * until a sync request works again or the user changes.
   */
  private sessionExpired = false;
  /** Bumped by every track load; a restore that finds it changed lets the user's choice stand. */
  private loadToken = 0;
  /** Playing this source was asked for; not one only loaded to be ready. */
  private wanted = false;
  /** Bumped whenever the queue is replaced; stale playlist fetches are dropped. */
  private queueToken = 0;

  get snapshot(): EngineSnapshot {
    return this.snap;
  }

  get timeSnapshot(): PlayerTime {
    return this.time;
  }

  subscribe(onSnapshot: (s: EngineSnapshot) => void, onTime: (t: PlayerTime) => void): () => void {
    this.onSnapshot = onSnapshot;
    this.onTime = onTime;
    onSnapshot(this.snap);
    onTime(this.time);
    return () => {
      this.onSnapshot = null;
      this.onTime = null;
    };
  }

  setToast(toast: Toast): void {
    this.toast = toast;
  }

  /** Wire up the <audio> element and page-level listeners. Returns the cleanup. */
  attach(audio: HTMLAudioElement): () => void {
    this.audio = audio;
    audio.playbackRate = audio.defaultPlaybackRate = this.snap.playbackRate;
    this.applyVolume();
    const listeners: Array<[EventTarget, string, EventListener]> = [
      [audio, 'play', this.handlePlay],
      [audio, 'playing', this.handlePlaying],
      [audio, 'waiting', this.handleWaiting],
      [audio, 'pause', this.handlePause],
      [audio, 'ended', this.handleEnded],
      [audio, 'timeupdate', this.handleTimeUpdate],
      [audio, 'loadedmetadata', this.handleDuration],
      [audio, 'loadedmetadata', this.handleNewSource],
      [audio, 'durationchange', this.handleDuration],
      [audio, 'canplay', this.handleCanPlay],
      [audio, 'error', this.handleError],
      [window, 'online', this.handleOnline],
      [window, 'focus', this.handleFocus],
      [window, 'pagehide', this.handlePageHide as EventListener],
      [window, 'pageshow', this.handlePageShow],
      [document, 'visibilitychange', this.handleVisibility],
      [document, 'keydown', this.handleKeyDown as EventListener],
    ];
    for (const [target, type, fn] of listeners) target.addEventListener(type, fn);
    if (typeof BroadcastChannel !== 'undefined') {
      this.tabs = new BroadcastChannel('ll-player');
      this.tabs.onmessage = this.handleOtherTab;
    }
    this.takeMediaControls();
    const tick = setInterval(this.tick, L.LOCAL_SAVE_INTERVAL_MS);
    return () => {
      for (const [target, type, fn] of listeners) target.removeEventListener(type, fn);
      this.tabs?.close();
      this.tabs = null;
      setMediaHandlers(null);
      clearInterval(tick);
      if (this.audio === audio) this.audio = null;
    };
  }

  private takeMediaControls(): void {
    setMediaHandlers({
      seekBy: (delta) => this.skip(delta),
      seekTo: (seconds, fast) => this.seek(seconds, fast),
      previous: () => this.prev(),
      next: () => this.next(),
    });
  }

  /**
   * The user joined a friend's shared session (sessions/follower.ts): this
   * player stops, keeps its place and leaves the keyboard, the lock screen and
   * the page's title alone until resume(). `onSleep` is called instead when
   * the sleep timer runs out.
   */
  suspend(onSleep: () => void): void {
    this.onSleep = onSleep;
    // What is still being looked up doesn't start anymore.
    this.startClaim++;
    if (this.audio && !this.audio.paused) this.audio.pause();
    setPlayingTitle(null);
    setMediaHandlers(null);
  }

  /** Between suspend() and resume(): the guest may control the host's player. */
  setGuestKeys(keys: GuestKeys | null): void {
    this.guestKeys = keys;
  }

  resume(): void {
    if (!this.onSleep) return;
    this.onSleep = null;
    this.guestKeys = null;
    if (!this.audio) return;
    this.takeMediaControls();
    updateMediaMetadata(this.snap.track, this.snap.playlist);
  }

  /** The sleep timer ran out. Returns whether that paused this player. */
  sleep(): boolean {
    const { onSleep } = this;
    const pauses = !onSleep && this.snap.isPlaying;
    onSleep?.();
    if (pauses) this.pause();
    return pauses;
  }

  /** What plays here and what follows by itself, for the guests of a shared session. */
  sharedState(): SharedState {
    const { track, playlist, queue, index, upNext, stopAtEnd, repeat, playbackRate } = this.snap;
    const { audio } = this;
    // Between two tracks (or two rounds of one) the element says that it is paused, but nobody paused it.
    const goesOn = !!audio?.ended && !audio.error && !this.remoteBase && this.goesOnAfterEnd();
    const ids = (tracks: readonly PlayableTrack[]) => tracks.slice(0, SHARED_QUEUE).map((t) => t.id);
    let next: PlayableTrack | undefined;
    if (track && !stopAtEnd && !(repeat === 'one' && !isSpoken(track.type))) {
      const index = L.nextIndex(this.snap);
      next = upNext[0] ?? (index === null ? undefined : this.q.queue[index]);
    }
    return {
      track_id: track?.id ?? null,
      next_track_id: next?.id ?? null,
      playlist_id: playlist?.id ?? null,
      // As in the queue (Queue.tsx).
      up_next_ids: ids(upNext),
      rest_ids: ids(queue.slice(index + 1, index + 1 + SHARED_QUEUE)),
      // What another device plays is only shown here.
      position: (this.remoteBase ? null : this.currentPosition()) ?? this.time.position,
      is_playing: !!track && !!audio && (goesOn || (!audio.paused && !audio.ended && !this.isStuck(audio))),
      playback_rate: playbackRate,
      recorded_at: this.serverNow(),
    };
  }

  /** It should play, but has no sound to: the guests wait where it is. */
  private isStuck(audio: HTMLAudioElement): boolean {
    return !!audio.error || (audio.readyState < 3 && !!this.waitingSince && Date.now() - this.waitingSince > STALLED_MS);
  }

  /** The logged-in user changed (null = logged out: stop syncing, clear the player). */
  setUser(userId: string | null): void {
    if (userId === this.userId) return;
    const hadUser = this.userId !== null;
    this.userId = userId;
    if (hadUser) this.reset();
    if (userId) void this.restore(userId);
  }

  // ===================================================================
  // Public actions (arrow fields: passed around unbound by the provider)
  // ===================================================================

  /**
   * For callers that fetch something before they can start it. Returns a
   * check that turns false once the user started anything else, so that the
   * slower of two answers doesn't replace what they picked last.
   */
  claimStart = (): (() => boolean) => {
    const claim = ++this.startClaim;
    return () => claim === this.startClaim;
  };

  /**
   * The device the controls are for, when that isn't this one: it plays what
   * is shown here, or was paused from here and is still there. Any other paused
   * device may well be asleep (a phone in a pocket), so "play" is for this one.
   */
  remoteTarget(): RemoteDevice | null {
    const remote = this.snap.remoteDevice;
    if (!remote || this.obeying || this.onSleep || !this.audio?.paused) return null;
    if (remote.isPlaying) return remote;
    return this.pausedThere === remote.deviceId && this.snap.devices.some((d) => d.device_id === remote.deviceId) ? remote : null;
  }

  playTrack = (track: PlayableTrack, opts: PlayOptions = {}): void => {
    this.saveOutgoing();
    // A single track: no playlist, no shuffle (as before).
    this.replaceQueue(L.EMPTY_QUEUE);
    this.update({ playlist: null, shuffle: false });
    this.startTrack(track, this.startPositionFor(track, opts));
  };

  toggleIfCurrent = (trackId: number): boolean => {
    if (this.snap.track?.id !== trackId) return false;
    this.togglePlay();
    return true;
  };

  playPlaylist = (playlist: PlaylistRef, tracks: PlayableTrack[], startIndex = 0, opts: PlayOptions = {}): void => {
    if (!tracks.length) return;
    this.saveOutgoing();
    const start = opts.shuffle ? Math.floor(Math.random() * tracks.length) : startIndex;
    const first = tracks[start] ?? tracks[0];
    // Shuffle stays as the user left it when starting a playlist, except
    // that podcasts and books play in order: they have no shuffle button.
    const shuffle = opts.shuffle ?? (!isSpoken(first.type) && this.snap.shuffle);
    const q = L.buildQueue(tracks, shuffle, first.id, (items) => L.startWith(shuffleArray(items), first.id));
    this.replaceQueue(q.index === -1 ? { ...q, index: 0 } : q);
    this.update({ playlist: { id: playlist.id, name: playlist.name }, shuffle });
    const track = this.q.queue[this.q.index];
    const autoplay = opts.autoplay ?? true;
    this.startTrack(track, this.startPositionFor(track, opts), autoplay);
    this.staysHere = !autoplay;
  };

  followDevices = (): void => {
    this.staysHere = false;
  };

  loadPlaybackState = (state: PlaybackState, opts: { autoplay?: boolean } = {}): void => {
    const track = state.track;
    if (!track) return;
    const autoplay = opts.autoplay ?? true;
    this.lastAdoptedMs = Math.max(this.lastAdoptedMs, state.recorded_at_ms);
    if (autoplay) {
      this.startClaim++;
      this.markAction();
      this.takeOver(false);
    }
    this.applyState({
      track,
      position: L.applyNearEndRestart(state.position, track.duration),
      playlist: state.playlist,
      shuffle: state.shuffle,
      autoplay,
      reuseSource: true,
    });
    if (autoplay) this.schedulePost();
  };

  play = (): void => {
    const audio = this.audio;
    if (!audio || !this.snap.track || !audio.getAttribute('src') || this.onSleep) return;
    const remote = this.remoteTarget();
    if (remote) {
      this.command(remote, { action: 'play' });
      this.showRemote({ isPlaying: true });
      this.awaitReport(remote);
      return;
    }
    this.markAction();
    // Playing here takes over from another device, from where it had got to.
    this.takeOver(true);
    // After a failed stream the element refuses to play until it is loaded
    // again: do that, from where it stopped.
    if (audio.error) this.loadSource(this.snap.track, this.time.position, true);
    else this.startPlayback();
  };

  pause = (): void => {
    const audio = this.audio;
    if (!audio) return;
    const remote = this.remoteTarget();
    if (remote) {
      this.command(remote, { action: 'pause' });
      this.pausedThere = remote.deviceId;
      this.showRemote({ isPlaying: false });
      return;
    }
    this.markAction();
    audio.pause();
  };

  togglePlay = (): void => {
    const audio = this.audio;
    if (!audio) return;
    const remote = this.remoteTarget();
    if (remote ? !remote.isPlaying : audio.paused) this.play();
    else this.pause();
  };

  seek = (seconds: number, fastSeek = false): void => {
    const audio = this.audio;
    if (!audio || !this.snap.track) return;
    const remote = this.remoteTarget();
    if (remote) {
      const position = L.clampPosition(seconds, this.duration());
      // Not for every step of a drag.
      if (fastSeek) return;
      this.command(remote, { action: 'seek', value: position });
      this.showRemote({ position });
      return;
    }
    this.markAction();
    // The user picked a position: stop showing the remote device's.
    this.remoteBase = null;
    this.update({ ended: false });
    const position = L.clampPosition(seconds, this.duration());
    if (fastSeek && !this.pending && typeof audio.fastSeek === 'function') {
      audio.fastSeek(position);
      this.emitTime(position);
    } else {
      this.seekQuietly(position);
    }
    this.schedulePost();
  };

  skip = (deltaSeconds: number): void => {
    // From what is shown: the estimate while another device is playing.
    const from = this.remoteBase ? this.time.position : (this.currentPosition() ?? this.time.position);
    const remote = this.remoteTarget();
    if (!remote) {
      this.seek(from + deltaSeconds);
      return;
    }
    // By how much, as only that device knows where it has got to.
    this.command(remote, { action: 'skip', value: deltaSeconds });
    this.showRemote({ position: L.clampPosition(from + deltaSeconds, this.duration()) });
  };

  next = (): void => {
    const remote = this.remoteTarget();
    if (remote) this.command(remote, { action: 'next' });
    else this.goNext(true);
  };

  private goNext(autoplay: boolean): void {
    if (this.snap.upNext.length) {
      this.playUpNext(0, autoplay);
      return;
    }
    const index = L.nextIndex(this.snap);
    if (index !== null) this.stepTo(index, autoplay);
  }

  prev = (): void => {
    const remote = this.remoteTarget();
    if (remote) {
      this.command(remote, { action: 'prev' });
      return;
    }
    const { track } = this.snap;
    // As music players do: a few seconds in, "previous" first goes back to
    // the start of the song.
    if (track && !isSpoken(track.type) && this.time.position > RESTART_SONG_AFTER_SECONDS) this.seek(0);
    else if (this.snap.playingQueued && this.q.queue[this.q.index]) this.stepTo(this.q.index);
    else if (!this.snap.playingQueued && L.hasPrev(this.q.queue.length, this.q.index)) this.stepTo(this.q.index - 1);
    else if (track && !isSpoken(track.type)) this.seek(0);
  };

  jumpTo = (
    index: number,
    list: 'queue' | 'upNext' = 'queue',
    { autoplay = true, ...opts }: Pick<PlayOptions, 'position' | 'exactPosition'> & { autoplay?: boolean } = {},
  ): void => {
    if (list === 'upNext') {
      if (this.snap.upNext[index]) this.playUpNext(index);
    } else if (this.q.queue[index]) this.stepTo(index, autoplay, opts);
  };

  enqueue = (track: PlayableTrack, where: 'next' | 'last'): void => {
    const remote = this.remoteTarget();
    if (remote) {
      this.command(remote, { action: 'enqueue', value: where === 'next' ? 1 : 0, track_id: track.id });
      return;
    }
    // Nothing to come after: just play it.
    if (!this.snap.track) {
      this.playTrack(track);
      return;
    }
    const { upNext } = this.snap;
    this.update({ upNext: where === 'next' ? [track, ...upNext] : [...upNext, track] });
  };

  /**
   * A page has just loaded this playlist (or it was changed): tracks in the
   * player take on their new names and type, and if it is the one playing,
   * so does the queue its new contents and order.
   */
  syncPlaylist = (playlist: PlaylistRef, items: readonly PlayableTrack[]): void => {
    const byId = new Map(items.map((t) => [t.id, t]));
    const renew = (t: PlayableTrack) => byId.get(t.id) ?? t;
    const { track, upNext } = this.snap;
    if (this.snap.playlist?.id === playlist.id && this.q.original.length) {
      const old = this.q;
      const known = new Set(old.original.map((t) => t.id));
      const added = items.filter((t) => !known.has(t.id));
      const shuffled = [...old.shuffled.filter((t) => byId.has(t.id)).map(renew), ...added];
      const original = [...items];
      const shuffle = this.snap.shuffle && !isSpoken(original[0]?.type);
      const queue = shuffle ? shuffled : original;
      // The one playing or, if it was taken out, the last before it that is left.
      let at = old.index;
      while (at >= 0 && !byId.has(old.queue[at].id)) at--;
      const index = at >= 0 ? queue.findIndex((t) => t.id === old.queue[at].id) : -1;
      this.q = { original, shuffled, queue, index };
      this.update({
        playlist: this.snap.playlist.name === playlist.name ? this.snap.playlist : { id: playlist.id, name: playlist.name },
        queue,
        index,
        shuffle,
        playingQueued: this.snap.playingQueued || (index >= 0 && queue[index].id !== track?.id),
      });
    }
    if (upNext.some((t) => byId.has(t.id))) this.update({ upNext: upNext.map(renew) });
    if (track) this.renewCurrent(byId.get(track.id));
  };

  /** Tracks were added to or taken out of a playlist elsewhere than on its page. */
  refreshPlaylist = async (playlistId: number): Promise<void> => {
    if (this.snap.playlist?.id !== playlistId) return;
    try {
      const { name, items } = await getPlaylist(playlistId);
      if (this.snap.playlist?.id === playlistId) this.syncPlaylist({ id: playlistId, name }, items);
    } catch {
      /* the queue stays as it is */
    }
  };

  /** A track was edited: show its new name, artist, cover and type wherever the player lists it. */
  syncTrack = (track: PlayableTrack): void => {
    const { name, artist, type, icon_url, duration } = track;
    const renew = (t: PlayableTrack) => (t.id === track.id ? { ...t, name, artist, type, icon_url, duration } : t);
    const { original, shuffled, queue, index } = this.q;
    this.q = { original: original.map(renew), shuffled: shuffled.map(renew), queue: queue.map(renew), index };
    this.update({ queue: this.q.queue, upNext: this.snap.upNext.map(renew) });
    this.renewCurrent(track);
    const { track: current, isPlaying } = this.snap;
    if (current?.id === track.id && current.duration > 0 && duration > 0 && Math.abs(current.duration - duration) > 2) {
      // It got another recording: the element still has the old one.
      const position = this.time.position < duration ? this.time.position : 0;
      this.loadSource({ ...current, duration }, position, isPlaying);
    }
  };

  /** A track was deleted: take it out of the queue and, if it is the current one, go on to the next. */
  forgetTrack = (trackId: number): void => {
    const { playlist, track, upNext, isPlaying } = this.snap;
    if (upNext.some((t) => t.id === trackId)) this.update({ upNext: upNext.filter((t) => t.id !== trackId) });
    if (playlist && this.q.original.some((t) => t.id === trackId)) {
      this.syncPlaylist(playlist, this.q.original.filter((t) => t.id !== trackId));
    }
    if (track?.id !== trackId) return;
    // Its position is of no use to the server any more.
    this.cancelScheduledPost();
    this.pauseQuietly();
    this.update({ track: null });
    if (L.canGoNext(this.snap)) this.goNext(isPlaying);
    else this.unload();
  };

  /**
   * The user may have lost access to tracks just now (they left a shared
   * playlist, or ended a friendship): forget those, the current one last.
   */
  recheckAccess = async (): Promise<void> => {
    const { userId } = this;
    const listed = () => [...this.q.original, ...this.snap.upNext, ...(this.snap.track ? [this.snap.track] : [])];
    const ids = [...new Set(listed().map((t) => t.id))];
    if (!userId || !ids.length) return;
    try {
      const { user_id, track_ids } = await getTrackAccess(ids);
      if (userId !== this.userId || String(user_id) !== String(userId)) return;
      const allowed = new Set(track_ids);
      const current = this.snap.track?.id;
      const lost = ids.filter((id) => !allowed.has(id)).sort((a, b) => Number(a === current) - Number(b === current));
      lost.forEach(this.forgetTrack);
    } catch {
      /* offline: they fail when they are played */
    }
  };

  private renewCurrent(current: PlayableTrack | undefined): void {
    const { track } = this.snap;
    if (!track || track.id !== current?.id) return;
    if (current.type === track.type && current.name === track.name && current.artist === track.artist && current.icon_url === track.icon_url) return;
    this.update({ track: { ...track, type: current.type, name: current.name, artist: current.artist, icon_url: current.icon_url } });
    if (current.type !== track.type) {
      this.applyRateFor(current);
      // Now that its position counts, keep the one it is at.
      this.schedulePost();
    }
  };

  removeFromUpNext = (index: number): void => {
    this.update({ upNext: this.snap.upNext.filter((_, i) => i !== index) });
  };

  clearUpNext = (): void => {
    if (this.snap.upNext.length) this.update({ upNext: [] });
  };

  /** Start a hand-queued track; those before it are dropped, the rest stay queued. */
  private playUpNext(index: number, autoplay = true): void {
    const track = this.snap.upNext[index];
    this.saveOutgoing();
    this.update({ playingQueued: true, upNext: this.snap.upNext.slice(index + 1) });
    this.startTrack(track, this.startPositionFor(track), autoplay);
  }

  markPlayed = (track: PlayableTrack, played: boolean): void => {
    const userId = this.userId;
    if (!userId || !isSpoken(track.type)) return;
    const position = played ? track.duration : 0;
    const recordedAt = this.serverNow();
    this.setOverride(track.id, position, recordedAt, false);
    this.bumpPositions();
    void (async () => {
      const local = await S.writeMark(userId, track.id, position, recordedAt);
      try {
        await this.timed(() =>
          postPlayback({ track_id: track.id, position, recorded_at: recordedAt, podcast_only: true, mark_only: true }),
        );
        if (local) await S.markMarkSynced(track.id, recordedAt);
        if (userId === this.userId) this.markOverrideSynced(track.id, recordedAt);
      } catch (err) {
        // Offline: replayed from IndexedDB later, like any other progress.
        if (userId !== this.userId) return;
        this.noteSyncFailure(err);
        this.replayPending = true;
      }
    })();
  };

  setStopAtEnd = (on: boolean): void => {
    this.update({ stopAtEnd: on });
  };

  toggleShuffle = (): void => {
    // A podcast or book waiting behind a song queued by hand stays in order.
    const shuffle = !this.snap.shuffle;
    if (shuffle && isSpoken(this.q.original[0]?.type)) return;
    // While a hand-queued track plays, the playlist goes on from q.index.
    const current = this.snap.playingQueued ? this.q.queue[this.q.index]?.id : this.snap.track?.id;
    const remote = this.remoteTarget();
    if (remote) this.command(remote, { action: 'shuffle', value: shuffle ? 1 : 0 });
    // A fresh order that starts from the current track, so everything else
    // in the playlist is still to come.
    if (shuffle) this.q = { ...this.q, shuffled: L.startWith(shuffleArray(this.q.original), current) };
    this.q = L.toggleQueueOrder(this.q, shuffle, current ?? null);
    this.update({ shuffle, queue: this.q.queue, index: this.q.index });
    if (remote) return;
    this.markAction();
    this.schedulePost();
  };

  setPlaybackRate = (rate: number): void => {
    const remote = this.remoteTarget();
    if (remote) this.command(remote, { action: 'rate', value: rate });
    const audio = this.audio;
    // defaultPlaybackRate too: load() resets playbackRate to it, which used
    // to drop the chosen speed on every track change.
    if (audio) audio.playbackRate = audio.defaultPlaybackRate = rate;
    this.savePrefs({ [rateKey(this.snap.track?.type)]: rate });
    this.update({ playbackRate: rate });
  };

  cycleRepeat = (): void => {
    const next: Record<L.RepeatMode, L.RepeatMode> = { off: 'all', all: 'one', one: 'off' };
    const repeat = next[this.snap.repeat];
    const remote = this.remoteTarget();
    if (remote) this.command(remote, { action: 'repeat', value: ['off', 'all', 'one'].indexOf(repeat) });
    this.savePrefs({ repeat });
    this.update({ repeat });
  };

  setVolume = (volume: number): void => {
    const v = Math.min(1, Math.max(0, volume));
    this.savePrefs({ volume: v, muted: false });
    this.update({ volume: v, muted: false });
    this.applyVolume();
  };

  toggleMute = (): void => {
    // Unmuting at volume 0 would still be silent.
    const muted = !(this.snap.muted || this.snap.volume === 0);
    const volume = !muted && this.snap.volume === 0 ? 0.5 : this.snap.volume;
    this.savePrefs({ volume, muted });
    this.update({ volume, muted });
    this.applyVolume();
  };

  private savePrefs(patch: Partial<PlaybackPrefs>): void {
    this.prefs = { ...this.prefs, ...patch };
    savePrefs(this.prefs);
  }

  private applyVolume(): void {
    if (!this.audio) return;
    this.audio.volume = this.snap.volume;
    this.audio.muted = this.snap.muted;
  }

  /** Switch to the speed remembered for this kind of track. */
  private applyRateFor(track: PlayableTrack): void {
    const rate = this.prefs[rateKey(track.type)];
    if (this.audio) this.audio.playbackRate = this.audio.defaultPlaybackRate = rate;
    this.update({ playbackRate: rate });
  }

  getPodcastPosition = (trackId: number, fallback: number, fallbackRecordedAtMs?: number | null): number =>
    this.podcastOverride(trackId, fallback, fallbackRecordedAtMs) ?? fallback;

  setDeviceName = (name: string): void => {
    this.update({ deviceName: saveDeviceName(name) });
  };

  clearAudioError = (): void => {
    this.update({ audioError: null });
  };

  // ===================================================================
  // Snapshot plumbing
  // ===================================================================

  private update(patch: Partial<EngineSnapshot>): void {
    const prev = this.snap;
    // Nothing changed (e.g. a poll adopting the same state again): don't
    // re-render every usePlayer() consumer.
    const keys = Object.keys(patch) as Array<keyof EngineSnapshot>;
    if (keys.every((key) => Object.is(prev[key], patch[key]))) return;
    const next = { ...prev, ...patch };
    // Leaving a track can change what getPodcastPosition() says about it.
    if (next.track?.id !== prev.track?.id && patch.positionsVersion === undefined) {
      next.positionsVersion = prev.positionsVersion + 1;
    }
    this.snap = next;
    if (!this.onSleep) {
      if (next.track !== prev.track || next.playlist !== prev.playlist) updateMediaMetadata(next.track, next.playlist);
      setPlayingTitle(next.isPlaying ? L.documentTitleFor(next.track) : null);
    }
    this.onSnapshot?.(next);
  }

  private bumpPositions(): void {
    this.update({ positionsVersion: this.snap.positionsVersion + 1 });
  }

  private replaceQueue(q: L.Queue): void {
    this.queueToken++;
    this.q = q;
    this.update({ queue: q.queue, index: q.index, playingQueued: false });
  }

  private emitTime(position: number, duration = this.duration()): void {
    if (position === this.time.position && duration === this.time.duration) return;
    this.time = { position, duration };
    this.onTime?.(this.time);
  }

  private duration(): number {
    return L.displayDuration(this.audio ? this.audio.duration : NaN, this.snap.track?.duration);
  }

  private device(): S.DeviceInfo {
    return { device_id: this.deviceId, device_name: this.snap.deviceName };
  }

  // ===================================================================
  // <audio> element
  // ===================================================================

  private startPositionFor(track: PlayableTrack, opts: PlayOptions = {}): number {
    const serverPosition = opts.position ?? track.position ?? 0;
    const serverRecordedAt = opts.position == null ? track.position_recorded_at_ms : undefined;
    return L.resolveStartPosition(track, {
      position: opts.position,
      exact: opts.exactPosition,
      override: this.podcastOverride(track.id, serverPosition, serverRecordedAt),
    });
  }

  /** The override to use for a podcast instead of the server's `serverPosition`; undefined when there is none. */
  private podcastOverride(trackId: number, serverPosition: number, serverRecordedAtMs?: number | null): number | undefined {
    const o = this.overrides.get(trackId);
    if (!o) return undefined;
    return L.pickPodcastPosition(o, { position: serverPosition, recordedAtMs: serverRecordedAtMs }, this.otherDeviceActivityMs);
  }

  /** Record a podcast position; an older capture never replaces a newer one. */
  private setOverride(trackId: number, position: number, recordedAt: number, synced: boolean): void {
    const current = this.overrides.get(trackId);
    if (current && current.recordedAt > recordedAt) return;
    this.overrides.set(trackId, { position, recordedAt, synced });
  }

  /** The server has the capture recorded at `recordedAt` (unless a newer local one replaced it). */
  private markOverrideSynced(trackId: number, recordedAt: number): void {
    const current = this.overrides.get(trackId);
    if (current && !current.synced && current.recordedAt <= recordedAt) this.overrides.set(trackId, { ...current, synced: true });
  }

  /**
   * Another device reported a state: it may have moved podcasts on that this
   * device holds synced overrides for (L.pickPodcastPosition).
   */
  private noteRemoteState(state: PlaybackState | null | undefined): void {
    if (!state || !L.isOtherDevice(state, this.deviceId)) return;
    const prevMs = this.otherDeviceActivityMs;
    const ms = state.recorded_at_ms;
    if (!(ms > prevMs)) return;
    this.otherDeviceActivityMs = ms;
    // Only re-render when some override's answer may have changed.
    for (const o of this.overrides.values()) {
      if (o.synced && o.recordedAt < ms && o.recordedAt >= prevMs) {
        this.bumpPositions();
        return;
      }
    }
  }

  /** Now on the server's clock (as best we know it): what recorded_at is sent as. */
  private serverNow(): number {
    return Math.round(Date.now() + (this.clock?.offsetMs ?? 0));
  }

  /** Run a playback request, sampling the clock offset from its server_time_ms. */
  private async timed<T extends { server_time_ms?: number }>(request: () => Promise<T>): Promise<T> {
    const sentAt = Date.now();
    const res = await request();
    this.clock = L.updateClockEstimate(this.clock, sentAt, Date.now(), Number(res?.server_time_ms));
    return res;
  }

  private stepTo(index: number, autoplay = true, opts: PlayOptions = {}): void {
    this.saveOutgoing();
    this.q = { ...this.q, index };
    this.update({ index, playingQueued: false });
    const track = this.q.queue[index];
    this.startTrack(track, this.startPositionFor(track, opts), autoplay);
  }

  /** A user-chosen track: take over from any remote device and play it. */
  private startTrack(track: PlayableTrack, startPosition: number, autoplay = true): void {
    this.staysHere = false;
    this.startClaim++;
    const remote = this.remoteTarget();
    if (remote && autoplay) {
      // It is played there; here it is only shown.
      this.command(remote, this.loadOrder(track, startPosition, true));
      this.loadSource(track, startPosition, false);
      this.showRemote({ isPlaying: true, position: startPosition });
      return;
    }
    this.markAction();
    this.takeOver(false);
    this.loadSource(track, startPosition, autoplay);
    // Report the track change even if autoplay is blocked (no 'play' event then).
    this.schedulePost();
  }

  /** If a track is playing, report its state before switching away from it. */
  private saveOutgoing(): void {
    if (this.snap.track && this.audio && !this.audio.paused) void this.persist('state');
  }

  private loadSource(track: PlayableTrack, startPosition: number, autoplay: boolean): void {
    const audio = this.audio;
    if (!audio) return;
    this.loadToken++;
    this.wanted = false;
    this.waitingSince = 0;
    this.pending = { position: startPosition, mode: autoplay ? 'afterPlay' : 'onReady' };
    this.update({ track, ended: false });
    this.applyRateFor(track);
    // Stop any current playback and fully disassociate the old source
    // before setting the new one.
    this.pauseQuietly();
    audio.removeAttribute('src');
    audio.load();
    audio.src = track.stream_url;
    audio.load();
    this.emitTime(startPosition, L.displayDuration(NaN, track.duration));
    if (autoplay) this.startPlayback();
  }

  /** play(), then seek to any pending start position once playback has begun. */
  private startPlayback(): void {
    const audio = this.audio;
    if (!audio) return;
    if (this.onSleep) {
      if (this.pending) this.pending.mode = 'onReady';
      if (audio.readyState > 0) this.applyPending();
      return;
    }
    this.wanted = true;
    this.update({ ended: false });
    const token = this.loadToken;
    if (this.pending) this.pending.mode = 'afterPlay';
    // Older engines return undefined (or throw) instead of a promise.
    let attempt: Promise<void>;
    try {
      attempt = Promise.resolve(audio.play());
    } catch (err) {
      attempt = Promise.reject(err);
    }
    attempt.then(
      () => {
        if (token === this.loadToken) this.applyPending();
      },
      (err: unknown) => {
        // Autoplay was prevented. Keep the start position for when the
        // user clicks play (or the element becomes ready).
        console.error('Playback was prevented:', err);
        // Another device asked, and this one wants a press of its own first.
        if (token === this.loadToken && (err as Error | null)?.name === 'NotAllowedError' && document.visibilityState === 'visible') {
          this.toast('Press play to listen here.');
        }
        if (token !== this.loadToken || !this.pending) return;
        this.pending.mode = 'onReady';
        if (audio.readyState > 0) this.applyPending();
      },
    );
  }

  private applyPending(): void {
    const audio = this.audio;
    const pending = this.pending;
    if (!audio || !pending) return;
    this.pending = null;
    try {
      audio.currentTime = pending.position;
    } catch {
      /* not seekable yet */
    }
    if (!this.remoteBase) this.emitTime(pending.position);
  }

  /** Move the playhead without reporting it (adopted state, takeover). */
  private seekQuietly(position: number): void {
    const audio = this.audio;
    if (!audio) return;
    if (this.pending) this.pending.position = position;
    else {
      try {
        audio.currentTime = position;
      } catch {
        /* not seekable yet */
      }
    }
    if (!this.remoteBase) this.emitTime(position);
  }

  /**
   * Pause without it counting as a user pause (so it isn't reported). The
   * pause is accounted for here rather than in handlePause: the 'pause'
   * event is only queued, and a load() right after (track switch, adopting
   * another track, logout) removes it, so it may never fire. handlePause
   * ignores a pause it already knows about.
   */
  private pauseQuietly(): void {
    const audio = this.audio;
    // State first, so a 'pause' event (however soon it fires) finds it known.
    if (this.snap.isPlaying) {
      this.update({ isPlaying: false });
    }
    if (audio && !audio.paused) audio.pause();
  }

  /** The playhead, or null while a new source is loading (currentTime reads 0 then). */
  private currentPosition(): number | null {
    const audio = this.audio;
    if (!audio) return null;
    if (this.pending) return this.pending.position;
    if (audio.readyState === 0 || isNaN(audio.currentTime)) return null;
    return audio.currentTime;
  }

  private handlePlay = (): void => {
    this.staysHere = false;
    this.update({ isPlaying: true });
    // Also covers play from the lock screen / OS controls (default handler).
    this.markAction();
    this.takeOver(true);
    this.schedulePost();
    this.tabs?.postMessage({ playing: this.userId, tab: TAB_ID });
  };

  /** Another tab of this browser (the same device to the server) started playing. */
  private handleOtherTab = (event: MessageEvent<{ playing?: string; tab?: string }>): void => {
    if (!this.snap.isPlaying || event.data?.playing !== this.userId || event.data.tab === TAB_ID) return;
    void this.persist('podcast', { isPlaying: false });
    this.cancelScheduledPost();
    this.pauseQuietly();
    // The shared state is the other tab's now.
    this.activeUntil = 0;
    this.toast('Playing in another tab');
  };

  // Lock-screen controls only take once the audio is iOS's Now Playing item.
  private handleWaiting = (): void => {
    this.waitingSince ||= Date.now();
  };

  private handlePlaying = (): void => {
    this.waitingSince = 0;
    renewMediaHandlers();
  };

  // A new source restarts iOS's Now Playing session, which drops the handlers.
  private handleNewSource = (): void => {
    refreshMediaHandlers();
  };

  // So may coming back from the background or the back/forward cache.
  private handlePageShow = (): void => {
    refreshMediaHandlers();
  };

  private handlePause = (): void => {
    // Not playing as far as we know: a quiet pause (pauseQuietly) already
    // accounted for this one.
    const wasPlaying = this.snap.isPlaying;
    this.update({ isPlaying: false });
    // They stay on the lock screen, and nothing runs here for long after this.
    refreshMediaHandlers();
    if (!wasPlaying) return;
    if (!this.audio || this.audio.ended) return; // 'ended' reports it
    this.markAction();
    this.schedulePost();
  };

  /** Repeat-one replays a song; repeat-all does too when there is nothing else to go to. */
  private replaysAtEnd(): boolean {
    const { track, stopAtEnd, repeat } = this.snap;
    return !!track && !isSpoken(track.type) && !stopAtEnd && (repeat === 'one' || (repeat === 'all' && !L.canGoNext(this.snap)));
  }

  /** At the end of a track: whether handleEnded() plays something next (rather than having stopped there). */
  private goesOnAfterEnd(): boolean {
    const { ended, stopAtEnd } = this.snap;
    return !ended && (this.replaysAtEnd() || (!stopAtEnd && L.canGoNext(this.snap)));
  }

  private handleEnded = (): void => {
    const track = this.snap.track;
    if (!track) return;
    this.markAction();
    const spoken = isSpoken(track.type);
    const { stopAtEnd } = this.snap;
    const replay = this.replaysAtEnd();
    // A finished podcast or chapter is saved at its end, which is what marks
    // it as played (it starts over next time: applyNearEndRestart). The next
    // track (if any) starts right away, so don't flash "paused" to other
    // devices.
    void this.persist('state', {
      position: spoken ? this.duration() : undefined,
      isPlaying: replay || (!stopAtEnd && L.canGoNext(this.snap)),
    });
    if (spoken) this.bumpPositions();
    if (replay) {
      this.seekQuietly(0);
      this.startPlayback();
      return;
    }
    if (stopAtEnd) {
      this.update({ stopAtEnd: false });
      this.toast('Playback stopped by sleep timer.');
    }
    if (!L.canGoNext(this.snap)) this.update({ ended: true });
    // With stopAtEnd the next one is only made ready, so play goes on from there.
    this.goNext(!stopAtEnd);
  };

  private handleTimeUpdate = (): void => {
    keepMediaHandlers();
    const audio = this.audio;
    if (!audio || this.pending || this.remoteBase) return;
    this.emitTime(audio.currentTime);
  };

  private handleDuration = (): void => {
    this.emitTime(this.time.position);
  };

  private handleCanPlay = (): void => {
    if (this.pending?.mode === 'onReady') this.applyPending();
  };

  // Diagnostic dump for intermittent stream failures, to read alongside the
  // browser's Network tab.
  private handleError = (): void => {
    const audio = this.audio;
    if (!audio) return;
    console.error('Audio Player Error:', audio.error);
    // Restored on opening the app: say so when the user wants to hear it.
    if (!this.wanted) return;
    const buffered: Array<[number, number]> = [];
    for (let i = 0; i < audio.buffered.length; i++) buffered.push([audio.buffered.start(i), audio.buffered.end(i)]);
    const details = L.formatAudioDiagnostics({
      now: new Date(),
      error: audio.error,
      track: this.snap.track,
      src: audio.currentSrc || audio.src,
      currentTime: audio.currentTime,
      duration: audio.duration,
      buffered,
      readyState: audio.readyState,
      networkState: audio.networkState,
      paused: audio.paused,
      online: navigator.onLine,
      visibility: document.visibilityState,
      serviceWorker: !!navigator.serviceWorker?.controller,
      userAgent: navigator.userAgent,
    });
    this.update({ audioError: { details } });
  };

  private handleKeyDown = (event: KeyboardEvent): void => {
    const player = this.onSleep ? this.guestKeys : this.snap.track && this;
    if (!player) return;
    const active = document.activeElement as HTMLElement | null;
    // A focused row/handle/badge that handles keys itself (it may also have
    // called preventDefault): Space there must not also toggle playback.
    const inWidget = !!active?.closest?.(L.SHORTCUT_EXCLUDED_SELECTOR);
    // The seek and volume bars have a use for the arrow keys, not for Space.
    const free = event.key === ' ' && active instanceof HTMLInputElement && active.type === 'range';
    if (!L.shouldHandleShortcut(event, active && !free ? active.tagName : null, !!active?.isContentEditable, inWidget)) return;
    switch (event.key) {
      case ' ':
        event.preventDefault();
        player.togglePlay();
        break;
      case 'ArrowLeft':
        event.preventDefault();
        player.skip(-15);
        break;
      case 'ArrowRight':
        event.preventDefault();
        player.skip(15);
        break;
    }
  };

  // ===================================================================
  // The user's other devices
  // ===================================================================

  setDevices = (devices: DeviceEntry[]): void => {
    if (JSON.stringify(devices) === JSON.stringify(this.snap.devices)) return;
    const shown = this.snap.remoteDevice?.deviceId;
    const lists = (list: DeviceEntry[]) => list.some((d) => d.device_id === shown);
    const dropped = !!shown && lists(this.snap.devices) && !lists(devices);
    this.update({ devices });
    // What it had is here now, paused. Not reported: should it only have been
    // out of reach, its next report brings it back.
    if (dropped) {
      this.gone = { deviceId: shown, atMs: Date.now() };
      this.takeOver(true);
    }
  };

  /** Move what is playing (or paused) to a device, this one included. */
  transferTo = (deviceId: string): void => {
    const audio = this.audio;
    const { track, remoteDevice } = this.snap;
    if (!audio || !track || this.onSleep) return;
    const playing = !audio.paused || !!remoteDevice?.isPlaying;
    if (deviceId === this.deviceId) {
      if (!remoteDevice) return;
      this.markAction();
      this.takeOver(true);
      if (playing) this.startPlayback();
      else this.schedulePost();
      return;
    }
    if (remoteDevice?.deviceId === deviceId) return;
    const position = (this.remoteBase ? null : this.currentPosition()) ?? this.time.position;
    const target = { deviceId, name: this.snap.devices.find((d) => d.device_id === deviceId)?.name ?? 'another device' };
    this.command(target, this.loadOrder(track, position, playing));
    // This device goes on until that one plays, so that nothing is lost if it can't.
    if (this.handoverTimer) clearTimeout(this.handoverTimer);
    this.handoverTimer = setTimeout(() => {
      if (this.snap.remoteDevice?.deviceId !== deviceId) this.toast(`Couldn't play on ${target.name}. Press play there.`, 'warning');
    }, HANDOVER_MS);
  };

  private loadOrder(track: PlayableTrack, position: number, play: boolean): DeviceOrder {
    return {
      action: 'load',
      value: position,
      track_id: track.id,
      playlist_id: this.snap.playlist?.id ?? null,
      shuffle: this.snap.shuffle,
      play,
      up_next_ids: this.snap.upNext.map((t) => t.id),
    };
  }

  private command(target: Pick<RemoteDevice, 'deviceId' | 'name'>, order: DeviceOrder): void {
    this.lookTimers.forEach(clearTimeout);
    void sendDeviceCommand(target.deviceId, order).then(
      () => {
        this.lookTimers = AFTER_COMMAND_MS.map((ms) => setTimeout(() => void this.poll(false), ms));
      },
      () => {
        this.toast(`Couldn't reach ${target.name}.`, 'warning');
        this.giveUpOn(target.deviceId);
        // What was to be played there is played here.
        if (order.action === 'play') this.play();
        void this.poll(false);
      },
    );
  }

  /** A device can be listed and still be asleep: see that it did start. */
  private awaitReport(target: RemoteDevice): void {
    const reported = this.lastAdoptedMs;
    if (this.playTimer) clearTimeout(this.playTimer);
    this.playTimer = setTimeout(() => {
      if (this.lastAdoptedMs !== reported || this.snap.remoteDevice?.deviceId !== target.deviceId) return;
      this.giveUpOn(target.deviceId);
      this.toast(`${target.name} didn't answer. Press play to listen here.`, 'warning');
    }, PLAY_REPORT_MS);
  }

  private giveUpOn(deviceId: string): void {
    if (this.snap.remoteDevice?.deviceId !== deviceId) return;
    this.pausedThere = null;
    this.showRemote({ isPlaying: false });
    this.setDevices(this.snap.devices.filter((d) => d.device_id !== deviceId));
  }

  /** Show what another device was just told to do, before it reports it. */
  private showRemote(change: { isPlaying?: boolean; position?: number }): void {
    const remote = this.snap.remoteDevice;
    if (!remote) return;
    const isPlaying = change.isPlaying ?? remote.isPlaying;
    const position = change.position ?? this.time.position;
    this.remoteBase = isPlaying ? { position, reported: position, atMs: Date.now(), reportAgeMs: 0 } : null;
    if (change.position !== undefined) this.update({ ended: false });
    this.update({ remoteDevice: { ...remote, isPlaying } });
    this.emitTime(position);
  }

  /** Do what another device says. */
  obey = (command: DeviceCommand): void => {
    // A friend's session has the sound.
    if (this.onSleep) return;
    this.obeying = true;
    try {
      const value = command.value ?? 0;
      switch (command.action) {
        case 'play':
          this.play();
          break;
        case 'pause':
          this.pause();
          break;
        case 'next':
          this.next();
          break;
        case 'prev':
          this.prev();
          break;
        case 'seek':
          this.seek(value);
          break;
        case 'skip':
          this.skip(value);
          break;
        case 'rate':
          this.setPlaybackRate(value);
          break;
        case 'shuffle':
          if (this.snap.shuffle !== !!value) this.toggleShuffle();
          break;
        case 'repeat': {
          const repeat = (['off', 'all', 'one'] as const)[value] ?? 'off';
          this.savePrefs({ repeat });
          this.update({ repeat });
          break;
        }
        case 'enqueue':
          if (command.track) this.enqueue(command.track, value ? 'next' : 'last');
          break;
        case 'load':
          this.load(command);
          break;
      }
    } finally {
      this.obeying = false;
    }
  };

  /** Another device handed over what to play. */
  private load(command: DeviceCommand): void {
    const { track } = command;
    if (!track) return;
    const play = !!command.play;
    this.saveOutgoing();
    this.staysHere = false;
    this.startClaim++;
    this.markAction();
    this.takeOver(false);
    this.applyState({
      track,
      position: command.value ?? 0,
      playlist: command.playlist ?? null,
      shuffle: !!command.shuffle,
      autoplay: play,
      reuseSource: true,
    });
    this.update({ upNext: command.up_next ?? [] });
    this.schedulePost();
  }

  // ===================================================================
  // Sync: local capture, server reports, polling
  // ===================================================================

  private markAction(): void {
    const now = Date.now();
    this.lastActionAt = now;
    this.activeUntil = now + L.ACTIVE_WINDOW_MS;
  }

  /** Only the active device reports state: it is playing, or the user just acted on it. */
  private isActive(): boolean {
    return (!!this.audio && !this.audio.paused) || Date.now() < this.activeUntil;
  }

  private capture(opts: PersistOptions): S.Capture | null {
    const audio = this.audio;
    const track = this.snap.track;
    if (!audio || !track) return null;
    // While another device plays what we show, the idle element sits where
    // the first adoption left it: report the estimate shown instead, not a
    // stale position that would roll podcast progress back.
    const position =
      opts.position ??
      (this.remoteBase ? L.tickRemote(this.remoteBase, Date.now(), this.duration()).position : this.currentPosition());
    if (position == null) return null;
    return {
      track,
      position,
      playlist: this.snap.playlist,
      shuffle: this.snap.shuffle,
      isPlaying: opts.isPlaying ?? !audio.paused,
      recordedAt: this.serverNow(),
      waiting: this.snap.playingQueued ? this.q.queue[this.q.index]?.id : undefined,
    };
  }

  /**
   * Capture the current state, write it to IndexedDB (local-first), and
   * for 'state' report it to the server ('podcast': only the podcast's
   * progress, not the shared playback state).
   */
  private async persist(mode: 'local' | 'state' | 'podcast', opts: PersistOptions = {}): Promise<void> {
    const userId = this.userId;
    const c = opts.capture ?? this.capture(opts);
    if (!userId || !c) return;
    if (mode === 'state' && !this.isActive()) return;
    if (isSpoken(c.track.type)) this.setOverride(c.track.id, c.position, c.recordedAt, false);
    const wrote = S.writeCapture(userId, c);

    let body: PlaybackUpdate | null = null;
    if (mode === 'state') {
      body = S.stateBody(c, this.device(), opts.seenRecordedAtMs);
      this.lastPostMs = Date.now();
    } else if (mode === 'podcast' && isSpoken(c.track.type)) {
      body = { track_id: c.track.id, position: c.position, recorded_at: c.recordedAt, podcast_only: true };
    }
    if (!body) return;
    const update = body;

    this.postsInFlight++;
    try {
      const [local, res] = await Promise.all([wrote, this.timed(() => postPlayback(update, { keepalive: opts.keepalive }))]);
      if (local) await S.markCaptureSynced(c, mode === 'state' ? 'all' : 'podcast');
      if (userId !== this.userId) return;
      if (isSpoken(c.track.type)) this.markOverrideSynced(c.track.id, c.recordedAt);
      this.noteRemoteState(res.state);
      if (mode === 'state') this.afterStateReport(c, res, opts.seenRecordedAtMs != null);
      this.noteSyncSuccess();
    } catch (err) {
      // Offline or server unreachable: the unsynced local copy is replayed
      // when connectivity returns ('online', or the next request that works).
      if (userId !== this.userId) return;
      this.noteSyncFailure(err);
      if (mode === 'state') this.lastOwnMs = Math.max(this.lastOwnMs, c.recordedAt);
      this.replayPending = true;
    } finally {
      this.postsInFlight--;
    }
  }

  /**
   * Bookkeeping after the server answered a state report. Only a report the
   * server applied counts as our newest state: one it rejected (an older
   * recorded_at, the active-device guard, a heartbeat that lost to a
   * takeover) must not hide the state that beat it from decideRemote.
   */
  private afterStateReport(c: S.Capture, res: PlaybackUpdateResponse, heartbeat: boolean): void {
    const state = res.state;
    if (res.applied_state !== false) {
      // The server may have clamped recorded_at: compare against what it stored.
      const stored = state && !L.isOtherDevice(state, this.deviceId) ? state.recorded_at_ms : c.recordedAt;
      this.lastOwnMs = Math.max(this.lastOwnMs, stored);
      return;
    }
    // A heartbeat lost: another device took over after we read the state.
    // Hand over now rather than at the next heartbeat (unless more reports
    // of ours are on the way, which the response may predate).
    if (heartbeat && this.postsInFlight === 1 && !this.postTimer && state) {
      this.handleRemote({ state, server_time_ms: res.server_time_ms }, false);
    }
  }

  /** A request worked: if earlier reports failed, push what was queued meanwhile. */
  private noteSyncSuccess(): void {
    this.sessionExpired = false;
    if (this.replayPending && Date.now() - this.lastReplayAt >= L.REPLAY_RETRY_MS) void this.replay();
  }

  /** A sync request failed; on a 401, stop background sync and say so once. */
  private noteSyncFailure(err: unknown): void {
    if (!(err instanceof ApiError) || err.status !== 401 || this.sessionExpired) return;
    this.sessionExpired = true;
    this.toast('Your session has expired. Log in again to keep playback in sync across devices.', 'warning');
  }

  /** Report soon, coalescing bursts (seek-bar drags, play right after a track change). */
  private schedulePost(): void {
    if (this.postTimer) clearTimeout(this.postTimer);
    this.postTimer = setTimeout(() => {
      this.postTimer = null;
      void this.persist('state');
    }, L.POST_DEBOUNCE_MS);
  }

  private cancelScheduledPost(): void {
    if (this.postTimer) clearTimeout(this.postTimer);
    this.postTimer = null;
  }

  private tick = (): void => {
    const audio = this.audio;
    if (!audio || !this.userId) return;
    const now = Date.now();
    const playing = !audio.paused;
    if (playing) void this.persist('local');
    if (this.remoteBase) this.tickRemoteEstimate(now);
    if (this.queueRetryAt && now >= this.queueRetryAt) this.retryQueue();
    // Expired session: keep saving locally, but don't poll the server every
    // few seconds for more 401s. Focus, 'online' and user actions still try.
    if (this.restoring || this.sessionExpired) return;
    const action = L.syncAction(document.visibilityState === 'visible', playing, now - this.lastPostMs, now - this.lastPollAt);
    if (action === 'heartbeat') void this.heartbeat();
    // Another window of this browser may have played on meanwhile.
    else if (action === 'poll') void this.poll(true);
  };

  /** While playing: check whether another device took over, else report our state. */
  private async heartbeat(): Promise<void> {
    if (this.pollInFlight) return;
    const startedAt = Date.now();
    this.lastPostMs = startedAt; // no second heartbeat while this one is in flight
    const token = this.loadToken;
    // Report the state as of the read, not as of its answer: a takeover
    // captured after the read started is then newer than this report, so
    // newest-wins keeps it even when the read didn't see it yet.
    const before = this.capture({});
    const remote = await this.fetchRemote();
    if (remote && this.handleRemote(remote, false) === 'yield') return;
    if (!this.audio || this.audio.paused) return;
    // A track change or user action meanwhile: capture afresh.
    const reuse = before && token === this.loadToken && this.lastActionAt < startedAt;
    await this.persist('state', {
      capture: reuse ? before : undefined,
      seenRecordedAtMs: remote ? (remote.state?.recorded_at_ms ?? 0) : undefined,
    });
  }

  private async poll(allowSameDevice: boolean): Promise<void> {
    if (this.pollInFlight || !this.userId || this.restoring) return;
    const remote = await this.fetchRemote();
    if (remote) this.handleRemote(remote, allowSameDevice);
  }

  /** GET /api/playback/; null on failure or when the answer may predate our own write. */
  private async fetchRemote(): Promise<PlaybackResponse | null> {
    const userId = this.userId;
    if (!userId) return null;
    this.pollInFlight = true;
    const startedAt = Date.now();
    this.lastPollAt = startedAt;
    try {
      const res = await this.timed(() => getPlayback());
      if (userId !== this.userId) return null;
      this.noteRemoteState(res.state);
      this.noteSyncSuccess();
      const pendingPosts = this.postsInFlight + (this.postTimer ? 1 : 0);
      return L.shouldIgnorePoll(pendingPosts, this.lastActionAt, startedAt) ? null : res;
    } catch (err) {
      if (userId === this.userId) this.noteSyncFailure(err);
      return null;
    } finally {
      this.pollInFlight = false;
    }
  }

  private handleRemote(res: PlaybackResponse, allowSameDevice: boolean): L.RemoteDecision['kind'] {
    const audio = this.audio;
    if (!audio || !res.state) return 'none';
    const { kind } = L.decideRemote({
      state: res.state,
      serverTimeMs: res.server_time_ms,
      deviceId: this.deviceId,
      lastOwnMs: this.lastOwnMs,
      lastAdoptedMs: this.lastAdoptedMs,
      localPlaying: !audio.paused,
      allowSameDevice,
    });
    // Someone is reading here. (The same book goes on from where it was heard elsewhere.)
    if (this.staysHere && kind === 'adopt' && res.state.playlist?.id !== this.snap.playlist?.id) return 'none';
    if (kind === 'yield') this.yieldTo(res.state, res.server_time_ms);
    else if (kind === 'adopt') this.adopt(res.state, res.server_time_ms);
    return kind;
  }

  /** Another device started playing: stop here without echoing the pause back. */
  private yieldTo(state: PlaybackState, serverTimeMs: number): void {
    // Keep this device's podcast progress; the shared state is theirs now.
    void this.persist('podcast', { isPlaying: false });
    this.cancelScheduledPost();
    this.pauseQuietly();
    this.activeUntil = 0;
    this.toast(`Playback moved to ${deviceLabel(state)}`);
    this.adopt(state, serverTimeMs);
  }

  /** Show a newer state from elsewhere, without autoplay. */
  private adopt(state: PlaybackState, serverTimeMs: number): void {
    const track = state.track;
    if (!track) return;
    this.lastAdoptedMs = Math.max(this.lastAdoptedMs, state.recorded_at_ms);
    // What a device reported before it left doesn't bring it back. (By the
    // report's age, as the clocks may differ.)
    if (state.device_id === this.gone?.deviceId && serverTimeMs - state.recorded_at_ms >= Date.now() - this.gone.atMs) return;
    const fromOther = L.isOtherDevice(state, this.deviceId);
    const playing = L.remoteIsPlaying(state, serverTimeMs);
    const position = L.estimateRemotePosition({ ...state, is_playing: playing }, serverTimeMs, track.duration);
    // Pages show (and playTrack resumes from) the other device's progress.
    // It came from the server: a synced override, as of the remote report.
    if (isSpoken(track.type)) this.setOverride(track.id, position, state.recorded_at_ms, true);
    this.noteRemoteState(state);
    const shown = playing ? position : L.restartIfEnded(position, track.duration);
    // While the other device plays, tick its position locally rather than
    // seeking the idle element on every report; the element catches up on
    // takeover or when the other device pauses.
    this.remoteBase =
      fromOther && playing
        ? {
            position,
            reported: state.position,
            atMs: Date.now(),
            reportAgeMs: Math.max(0, serverTimeMs - state.recorded_at_ms),
          }
        : null;
    this.applyState({
      track,
      position: shown,
      playlist: state.playlist,
      shuffle: state.shuffle,
      autoplay: false,
      reuseSource: true,
      seek: !this.remoteBase,
    });
    this.update({ ended: shown !== position });
    // Keep the current object when nothing changed (adoption repeats every few seconds).
    const current = this.snap.remoteDevice;
    const name = deviceLabel(state);
    const unchanged =
      fromOther && current && current.deviceId === state.device_id && current.name === name && current.isPlaying === playing;
    this.update({
      remoteDevice: unchanged ? current : fromOther ? { deviceId: state.device_id, name, isPlaying: playing } : null,
    });
    this.emitTime(shown);
  }

  private takeOver(seekToEstimate: boolean): void {
    this.pausedThere = null;
    if (!this.snap.remoteDevice && !this.remoteBase) return;
    const base = this.remoteBase;
    this.remoteBase = null;
    if (base && seekToEstimate) this.seekQuietly(L.tickRemote(base, Date.now(), this.duration()).position);
    this.update({ remoteDevice: null });
  }

  private tickRemoteEstimate(now: number): void {
    const base = this.remoteBase;
    if (!base) return;
    const est = L.tickRemote(base, now, this.duration());
    if (!est.stale) {
      this.emitTime(est.position);
      return;
    }
    // No report for too long: the other device went away without saying so.
    this.remoteBase = null;
    this.seekQuietly(est.position);
    const remote = this.snap.remoteDevice;
    if (remote) this.update({ remoteDevice: { ...remote, isPlaying: false } });
  }

  /** Load a whole state (restore, adoption, bookmark). */
  private applyState(s: {
    track: PlayableTrack;
    position: number;
    playlist: PlaylistRef | null;
    shuffle: boolean;
    autoplay: boolean;
    /** Keep the loaded source when it is the same track (seek instead of reloading). */
    reuseSource: boolean;
    /** With reuseSource: move the playhead to `position` (default true). */
    seek?: boolean;
  }): void {
    const audio = this.audio;
    if (!audio) return;
    // A stream that failed has to be loaded again to play (as in play()).
    const broken = s.autoplay && !!audio.error;
    const sameSource = s.reuseSource && this.snap.track?.id === s.track.id && !!audio.getAttribute('src') && !broken;
    if (!sameSource) this.saveOutgoing();
    const playingQueued = this.setQueueFor(s.playlist, s.shuffle, s.track.id);
    // Keep the current object for an unchanged playlist (adoption repeats every few seconds).
    const current = this.snap.playlist;
    const playlist =
      s.playlist && current && current.id === s.playlist.id && current.name === s.playlist.name ? current : s.playlist;
    this.update({ playlist, shuffle: s.shuffle, queue: this.q.queue, index: this.q.index, playingQueued });
    if (!sameSource) {
      this.loadSource(s.track, s.position, s.autoplay);
      return;
    }
    if (s.seek !== false) this.seekQuietly(s.position);
    if (s.autoplay) this.startPlayback();
  }

  /**
   * Point the queue at `playlist`, reusing the loaded one when it is the same
   * playlist. True when the track isn't in it, so was queued by hand.
   */
  private setQueueFor(playlist: PlaylistRef | null, shuffle: boolean, trackId: number): boolean {
    if (playlist && this.snap.playlist?.id === playlist.id && this.q.original.length) {
      const waiting = this.q.queue[this.q.index]?.id;
      this.q = L.toggleQueueOrder(this.q, shuffle, trackId);
      if (this.q.index >= 0) return false;
      this.q = L.toggleQueueOrder(this.q, shuffle, waiting ?? null);
      return waiting !== undefined;
    }
    this.queueToken++;
    this.q = L.EMPTY_QUEUE;
    if (playlist) void this.loadQueue(playlist, this.queueToken);
    return false;
  }

  private async loadQueue(playlist: PlaylistRef, token: number): Promise<void> {
    try {
      const detail = await getPlaylist(playlist.id);
      if (token !== this.queueToken) return;
      const { items } = detail;
      const shuffle = this.snap.shuffle && !isSpoken(items[0]?.type);
      const current = this.snap.track?.id ?? null;
      const has = (id: number) => items.some((t) => t.id === id);
      const hint = this.waitingHint;
      let waiting: number | undefined;
      if (hint && hint.trackId === current && hint.playlistId === playlist.id && has(hint.waiting)) waiting = hint.waiting;
      // A track that isn't in the playlist was queued by hand during it: go
      // on after the one played last instead of starting over.
      else if (current !== null && !has(current)) waiting = items[L.lastPlayedIndex(items)]?.id;
      const from = waiting ?? current;
      this.q = L.buildQueue(items, shuffle, from, (list) => L.startWith(shuffleArray(list), from));
      this.update({ shuffle, queue: this.q.queue, index: this.q.index, playingQueued: waiting !== undefined });
    } catch (err) {
      if (token !== this.queueToken) return;
      console.error('Failed to load playlist tracks:', err);
      this.q = L.EMPTY_QUEUE;
      const gone = err instanceof ApiError && (err.status === 404 || err.status === 403);
      if (!gone) this.queueRetryAt = Date.now() + QUEUE_RETRY_MS;
      this.update({ playlist: gone ? null : this.snap.playlist, queue: L.EMPTY_QUEUE.queue, index: -1 });
    }
  }

  private retryQueue(): void {
    this.queueRetryAt = 0;
    const { playlist } = this.snap;
    if (playlist && !this.q.original.length) void this.loadQueue(playlist, ++this.queueToken);
  }

  // ===================================================================
  // Session lifecycle
  // ===================================================================

  /** Restore on login/load: the newer of the cloud state and this device's local capture. */
  private async restore(userId: string): Promise<void> {
    const token = this.loadToken;
    this.restoring = true;
    try {
      const local = await S.readLocal(userId);
      if (userId !== this.userId) return;
      local.podcastOverrides.forEach((o, trackId) => this.setOverride(trackId, o.position, o.recordedAt, false));
      this.lastOwnMs = Math.max(this.lastOwnMs, local.state?.recordedAt ?? 0);
      // Push any progress recorded while offline back to the server.
      void this.replay();

      let cloud: PlaybackResponse | null = null;
      try {
        cloud = await this.timed(() => getPlayback());
      } catch {
        /* offline: local state only */
      }
      if (userId !== this.userId) return;
      this.noteRemoteState(cloud?.state);
      this.lastPollAt = Date.now();
      this.bumpPositions();
      if (token !== this.loadToken) return; // the user already started something

      const cloudState = cloud?.state?.track ? cloud.state : null;
      if (local.state?.playlist && local.state.waiting !== undefined && !(cloudState && L.isOtherDevice(cloudState, this.deviceId))) {
        this.waitingHint = { trackId: local.state.track.id, playlistId: local.state.playlist.id, waiting: local.state.waiting };
      }
      // A state without its track: that one was deleted, or is no longer shared.
      const gone = !!cloud?.state && !cloudState;
      const source = L.pickRestoreSource(
        cloudState ? cloudState.recorded_at_ms : null,
        local.state && !gone ? { recordedAt: local.state.recordedAt, hasTrack: !!local.state.track } : null,
      );
      if (source === 'local' && local.state) {
        const s = local.state;
        this.applyState({
          track: s.track,
          position: L.restartIfEnded(L.restoreStartPosition(s.track.type, s.position, false), s.track.duration),
          playlist: s.playlist ?? null,
          shuffle: !!s.shuffle,
          autoplay: false,
          reuseSource: false,
        });
        this.update({ ended: hasEnded(s.position, s.track.duration) });
      } else if (source === 'cloud' && cloud && cloudState?.track) {
        if (L.isOtherDevice(cloudState, this.deviceId)) {
          this.adopt(cloudState, cloud.server_time_ms);
        } else {
          this.lastAdoptedMs = Math.max(this.lastAdoptedMs, cloudState.recorded_at_ms);
          this.applyState({
            track: cloudState.track,
            position: L.restartIfEnded(
              L.restoreStartPosition(cloudState.track.type, cloudState.position, false),
              cloudState.track.duration,
            ),
            playlist: cloudState.playlist,
            shuffle: cloudState.shuffle,
            autoplay: false,
            reuseSource: false,
          });
          this.update({ ended: hasEnded(cloudState.position, cloudState.track.duration) });
        }
      }
    } finally {
      if (userId === this.userId) this.restoring = false;
    }
  }

  private async replay(): Promise<void> {
    const userId = this.userId;
    if (this.replaying || !userId || navigator.onLine === false) return;
    this.replaying = true;
    this.replayPending = false;
    try {
      const result = await S.replayOffline(userId, {
        device: this.device(),
        post: (body) => this.timed(() => postPlayback(body)),
        skipState: () => !!this.audio && !this.audio.paused,
      });
      if (userId !== this.userId) return;
      if (result.incomplete) this.retryReplayLater();
      for (const { trackId, recordedAt } of result.applied) this.markOverrideSynced(trackId, recordedAt);
      if (result.cleared.length) {
        // The cloud had fresher progress for these podcasts; stop
        // preferring our stale local position.
        for (const id of result.cleared) this.overrides.delete(id);
        this.bumpPositions();
      }
    } catch {
      if (userId === this.userId) this.retryReplayLater();
    } finally {
      this.replaying = false;
    }
  }

  /** Records are still queued after a replay: try again, but not on every request. */
  private retryReplayLater(): void {
    this.replayPending = true;
    this.lastReplayAt = Date.now();
  }

  /** Logged out (or another user): stop, forget everything, report nothing. */
  private reset(): void {
    this.overrides.clear();
    this.staysHere = false;
    this.otherDeviceActivityMs = 0;
    this.replayPending = false;
    this.sessionExpired = false;
    this.lastOwnMs = this.lastAdoptedMs = this.lastPostMs = this.lastPollAt = this.lastActionAt = 0;
    this.unload();
    this.update({ shuffle: false });
  }

  /** Nothing in the player any more. */
  private unload(): void {
    const audio = this.audio;
    this.cancelScheduledPost();
    this.lookTimers.forEach(clearTimeout);
    if (this.handoverTimer) clearTimeout(this.handoverTimer);
    if (this.playTimer) clearTimeout(this.playTimer);
    this.pausedThere = null;
    this.loadToken++;
    this.queueToken++;
    this.pending = null;
    this.remoteBase = null;
    this.q = L.EMPTY_QUEUE;
    this.startClaim++;
    this.activeUntil = 0;
    if (audio) {
      this.pauseQuietly();
      audio.removeAttribute('src');
      audio.load();
    }
    this.update({
      track: null,
      playlist: null,
      queue: L.EMPTY_QUEUE.queue,
      index: -1,
      playingQueued: false,
      ended: false,
      upNext: [],
      isPlaying: false,
      stopAtEnd: false,
      remoteDevice: null,
      devices: [],
      audioError: null,
    });
    this.emitTime(0, 0);
  }

  // ===================================================================
  // Page events
  // ===================================================================

  private handleOnline = (): void => {
    if (this.queueRetryAt) this.retryQueue();
    void this.replay();
    void this.poll(false);
  };

  private handleFocus = (): void => {
    void this.poll(true);
  };

  // Coming back to the page also adopts newer same-user state ("pause on
  // the phone, open the laptop").
  private handleVisibility = (): void => {
    if (document.visibilityState !== 'visible') {
      // The lock screen may be next.
      if (this.snap.isPlaying) renewMediaHandlers();
      return;
    }
    refreshMediaHandlers();
    void this.poll(true);
  };

  private handlePageHide = (event: PageTransitionEvent): void => {
    if (!this.userId || !this.isActive()) return;
    this.cancelScheduledPost();
    // A page that is going away stops playing; one entering the
    // back/forward cache may come back as it was.
    void this.persist('state', { isPlaying: event.persisted ? undefined : false, keepalive: true });
  };
}
