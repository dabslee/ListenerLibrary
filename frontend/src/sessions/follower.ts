// Plays what the host of a shared session plays, at the same place. It has an
// <audio> element of its own, so that the user's own player (player/engine.ts)
// keeps what it had for when they leave.
//
// The host's player reports where it is; from that and the time since (on the
// server's clock) follows where it is now. Small differences are made up for
// by playing a little faster or slower, others by a jump.

import { ApiError } from '../api/client';
import { getSharedSession, joinSharedSession, leaveSharedSession } from '../api/endpoints';
import type { JoinedSession } from '../api/types';
import type { PlayableTrack, PlayerTime } from '../player/context';
import { TAB_ID } from '../player/device';
import { displayDuration, updateClockEstimate, type ClockEstimate } from '../player/logic';

export const POLL_MS = 2000;
const POLL_TIMEOUT_MS = 10_000;
/** Seconds off that take a jump, that are worth making up for, and that are near enough. */
const JUMP_AT = 1.5;
const NUDGE_AT = 0.25;
const CLOSE = 0.08;
/** How much faster or slower to play for that. */
const NUDGE = 0.04;
/** Between two jumps to catch up: the first may still be loading. */
const JUMP_GAP_MS = 3000;
/** How long before its end (seconds) the host's track is as good as over. */
const NEAR_END = 8;
/** Between two attempts to load a track. */
const RETRY_MS = 5000;

/** 10 ms of silence. */
const SILENCE =
  'data:audio/wav;base64,UklGRnQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YVAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==';

/** Why it stopped by itself: the session is over (or the user was taken out), or another tab plays now. */
export type Ending = 'over' | 'otherTab';

export interface FollowerSnapshot {
  /** null while not in one. */
  session: JoinedSession | null;
  /** What is heard: for a moment, it can be ahead of `session`. */
  track: PlayableTrack | null;
  isPlaying: boolean;
  /** The browser or the system stopped the sound: it takes a tap to go on. */
  blocked: boolean;
  /** The track can't be loaded. */
  failed: boolean;
}

/** Where the host was, and when (server clock). */
interface Anchor {
  track: PlayableTrack | null;
  position: number;
  atMs: number;
  playing: boolean;
  rate: number;
}

const NOTHING: Anchor = { track: null, position: 0, atMs: 0, playing: false, rate: 1 };
const IDLE: FollowerSnapshot = { session: null, track: null, isPlaying: false, blocked: false, failed: false };

export class SessionFollower {
  private snap = IDLE;
  private anchor = NOTHING;
  private clock: ClockEstimate | null = null;
  /** The track that ended here before the host's did. */
  private aheadOf: number | null = null;
  /** The next correction is a jump, however small. */
  private jumpNext = false;
  private jumpedAt = 0;
  /** The browser or the system stopped the sound: it doesn't come back without a tap. */
  private needsTap = false;
  private loadedAt = 0;
  private failures = 0;
  private polling = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  /** Goes up with every session joined or left: answers about an earlier one are dropped. */
  private run = 0;
  private tabs: BroadcastChannel | null = null;
  private userId = '';
  /** What was asked for and isn't answered yet, and the session to go back to if that fails. */
  private joining: number | undefined;
  private cameFrom: number | undefined;

  constructor(
    private audio: HTMLAudioElement,
    private onChange: (snap: FollowerSnapshot) => void,
    private onTime: (time: PlayerTime) => void,
    private onEnding: (session: JoinedSession, why: Ending) => void,
  ) {}

  /** Join a session. Call it straight from a click: browsers want one before they let anything play. */
  async join(id: number, userId: string): Promise<void> {
    const previous = this.snap.session?.id ?? this.cameFrom;
    this.stop();
    const run = this.run;
    this.joining = id;
    this.cameFrom = previous;
    // iOS only lets an element go on to other sounds after it played one in a tap.
    this.audio.src = SILENCE;
    this.audio.play()?.catch(() => {});
    try {
      await this.enter(id, userId, run);
    } catch (err) {
      // Back to the one they were in.
      if (previous !== undefined && previous !== id && run === this.run) {
        this.joining = previous;
        await this.enter(previous, userId, run).catch(() => {});
      }
      throw err;
    } finally {
      if (run === this.run) this.joining = this.cameFrom = undefined;
    }
  }

  private async enter(id: number, userId: string, run: number): Promise<void> {
    const session = await this.timed(() => joinSharedSession(id));
    if (run !== this.run) {
      // Unless it was asked for again meanwhile.
      if (this.joining !== id && this.snap.session?.id !== id) leaveSharedSession(id).catch(() => {});
      return;
    }
    this.userId = userId;
    this.listenToElement(true);
    if (typeof BroadcastChannel !== 'undefined') {
      // The one the players of all tabs share (engine.ts).
      this.tabs = new BroadcastChannel('ll-player');
      this.tabs.onmessage = this.handleOtherTab;
    }
    this.apply(session);
    this.timer = setInterval(() => void this.poll(), POLL_MS);
  }

  leave(): void {
    const id = this.snap.session?.id ?? this.cameFrom;
    this.stop();
    if (id !== undefined) leaveSharedSession(id).catch(() => {});
  }

  /** Go on after the sound was stopped. From a click, too. */
  listen = (): void => {
    if (!this.snap.session) return;
    this.needsTap = false;
    this.update({ blocked: false });
    this.jumpNext = true;
    this.follow();
    void this.poll();
  };

  setVolume(volume: number, muted: boolean): void {
    this.audio.volume = volume;
    this.audio.muted = muted;
  }

  private stop(): void {
    this.run++;
    clearInterval(this.timer);
    this.listenToElement(false);
    this.tabs?.close();
    this.tabs = null;
    this.polling = false;
    this.anchor = NOTHING;
    this.aheadOf = null;
    this.needsTap = false;
    this.joining = this.cameFrom = undefined;
    this.unload();
    this.update(IDLE);
    this.onTime({ position: 0, duration: 0 });
  }

  private end(why: Ending): void {
    const { session } = this.snap;
    this.stop();
    if (session) this.onEnding(session, why);
  }

  private listenToElement(on: boolean): void {
    const change = on ? 'addEventListener' : 'removeEventListener';
    this.audio[change]('play', this.handlePlay);
    this.audio[change]('pause', this.handlePause);
    this.audio[change]('ended', this.handleEnded);
    this.audio[change]('error', this.handleError);
    this.audio[change]('loadedmetadata', this.handleLoaded);
    this.audio[change]('timeupdate', this.emitTime);
    document[change]('visibilitychange', this.handleVisibility);
    window[change]('online', this.handleVisibility);
    window[change]('pagehide', this.handlePageHide as EventListener);
  }

  // --- What the host does ---

  private async timed(request: () => Promise<{ session: JoinedSession }>): Promise<JoinedSession> {
    const sentAt = Date.now();
    const { session } = await request();
    this.clock = updateClockEstimate(this.clock, sentAt, Date.now(), session.server_time_ms);
    return session;
  }

  private async poll(): Promise<void> {
    const id = this.snap.session?.id;
    if (id === undefined || this.polling) return;
    const run = this.run;
    this.polling = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), POLL_TIMEOUT_MS);
    try {
      const session = await this.timed(() => getSharedSession(id, { signal: controller.signal }));
      if (run === this.run) this.apply(session);
    } catch (err) {
      // Otherwise it goes on as it was until the server can be reached.
      if (run === this.run && err instanceof ApiError && err.status === 404) this.end('over');
    } finally {
      clearTimeout(timeout);
      if (run === this.run) this.polling = false;
    }
  }

  private serverNow(): number {
    return Date.now() + (this.clock?.offsetMs ?? 0);
  }

  /** Where the host is now. */
  private expected(anchor = this.anchor): number {
    const { track, position, atMs, playing, rate } = anchor;
    const now = playing ? position + (Math.max(0, this.serverNow() - atMs) / 1000) * rate : position;
    return track && track.duration > 0 ? Math.min(now, track.duration) : now;
  }

  private apply(session: JoinedSession): void {
    this.update({ session });
    const { track } = session;
    const next: Anchor = {
      track,
      position: session.position,
      atMs: session.recorded_at_ms,
      playing: session.is_playing && !!track,
      rate: session.playback_rate,
    };
    if (this.aheadOf !== null) {
      // The host is about to get where this player already is.
      if (track?.id === this.aheadOf && next.playing && this.expected(next) > track.duration - NEAR_END) return;
      this.aheadOf = null;
    }
    // The host went elsewhere in the track, rather than this player being off.
    if (track?.id === this.anchor.track?.id && Math.abs(this.expected(next) - this.expected()) > 1) this.jumpNext = true;
    this.anchor = next;
    this.follow();
  }

  // --- This player ---

  /** Bring the element to where the host is. */
  private follow(): void {
    const { audio } = this;
    const { track, playing, rate, position } = this.anchor;
    if (!track) {
      this.unload();
      this.update({ track: null, isPlaying: false, blocked: false, failed: false });
      this.onTime({ position: 0, duration: 0 });
      return;
    }
    if (track.id !== this.snap.track?.id) {
      this.failures = 0;
      this.load(track);
    } else {
      this.update({ track });
      if (audio.error && Date.now() - this.loadedAt >= RETRY_MS) this.load(track);
    }
    if (audio.error) return;
    if (!playing) {
      if (!audio.paused) audio.pause();
      this.update({ blocked: false });
      this.setRate(rate);
      if (audio.readyState > 0 && Math.abs(audio.currentTime - position) > 0.3) audio.currentTime = position;
      this.jumpNext = audio.readyState === 0;
    } else {
      this.correct();
      if (this.needsTap) this.update({ blocked: true });
      else if (audio.paused && !audio.ended) this.play();
    }
    this.emitTime();
  }

  private load(track: PlayableTrack): void {
    const { audio } = this;
    // Going from one sound to another has no 'pause' event.
    this.update({ track, isPlaying: false, failed: this.failures > 1 });
    this.loadedAt = Date.now();
    this.jumpNext = true;
    audio.src = track.stream_url;
    audio.load();
    this.setRate(this.anchor.rate);
  }

  private unload(): void {
    const { audio } = this;
    if (!audio.getAttribute('src')) return;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }

  private setRate(rate: number): void {
    // load() goes back to the default.
    this.audio.defaultPlaybackRate = rate;
    if (this.audio.playbackRate !== rate) this.audio.playbackRate = rate;
  }

  private play(): void {
    const run = this.run;
    this.audio.play()?.catch((err: unknown) => {
      // The others are for a source that was replaced or can't be loaded.
      if (run === this.run && (err as Error)?.name === 'NotAllowedError') this.stopped();
    });
  }

  private correct(): void {
    const { audio } = this;
    const { rate } = this.anchor;
    if (audio.readyState === 0) return;
    const to = this.expected();
    // The host is at the end, and so is or soon will be this player.
    if (!this.jumpNext && to >= this.duration() - 0.1) return;
    const off = audio.currentTime - to;
    // One that waits for data won't get it sooner elsewhere.
    const mayJump = audio.readyState >= 3 && Date.now() - this.jumpedAt >= JUMP_GAP_MS;
    if (this.jumpNext || (Math.abs(off) > JUMP_AT && mayJump)) {
      this.jumpNext = false;
      this.jumpedAt = Date.now();
      if (Math.abs(off) > NUDGE_AT) audio.currentTime = to;
      this.setRate(rate);
      return;
    }
    const nudged = audio.playbackRate !== rate;
    if (Math.abs(off) > (nudged ? CLOSE : NUDGE_AT)) audio.playbackRate = rate * (off > 0 ? 1 - NUDGE : 1 + NUDGE);
    else this.setRate(rate);
  }

  private duration(): number {
    return displayDuration(this.audio.duration, this.snap.track?.duration) || Infinity;
  }

  private emitTime = (): void => {
    const { audio } = this;
    if (!this.snap.track) return;
    const waiting = audio.readyState === 0 || this.jumpNext || this.snap.blocked;
    this.onTime({ position: waiting ? this.expected() : audio.currentTime, duration: displayDuration(audio.duration, this.snap.track.duration) });
  };

  private update(patch: Partial<FollowerSnapshot>): void {
    const keys = Object.keys(patch) as Array<keyof FollowerSnapshot>;
    if (keys.every((key) => Object.is(this.snap[key], patch[key]))) return;
    this.snap = { ...this.snap, ...patch };
    this.onChange(this.snap);
  }

  private handleLoaded = (): void => {
    this.failures = 0;
    this.update({ failed: false });
    this.follow();
  };

  private stopped(): void {
    this.needsTap = true;
    this.update({ blocked: this.anchor.playing, isPlaying: false });
  }

  private handlePlay = (): void => {
    this.needsTap = false;
    this.update({ isPlaying: true, blocked: false });
    this.tabs?.postMessage({ playing: this.userId, tab: TAB_ID, session: this.snap.session?.id });
  };

  private handlePause = (): void => {
    this.update({ isPlaying: false });
    // Unplugged headphones, a phone call. Only the host pauses.
    if (this.anchor.playing && !this.audio.ended && this.audio.paused && this.audio.readyState > 0) this.stopped();
  };

  private handleEnded = (): void => {
    const { session, track } = this.snap;
    const next = session?.next_track;
    if (track && next && next.id !== track.id && this.anchor.playing && this.anchor.track?.id === track.id && session.track?.id === track.id) {
      // Not to wait for the host to say so.
      this.aheadOf = track.id;
      this.anchor = { ...this.anchor, track: next, position: 0, atMs: this.serverNow() };
      this.follow();
    }
    void this.poll();
  };

  private handleError = (): void => {
    if (!this.snap.track || !this.audio.error) return;
    console.error('Shared session audio error:', this.audio.error);
    this.failures++;
    this.update({ isPlaying: false, failed: this.failures > 1 });
    // The host may have gone on to another track. Otherwise a later poll tries again.
    void this.poll();
  };

  private handleVisibility = (): void => {
    if (document.visibilityState === 'visible') void this.poll();
  };

  private handleOtherTab = (event: MessageEvent<{ playing?: string; tab?: string; session?: number }>): void => {
    const { session } = this.snap;
    if (!session || event.data?.playing !== this.userId || event.data.tab === TAB_ID) return;
    // Unless that tab is in the same session now, which leaving would end for it, too.
    if (event.data.session !== session.id) leaveSharedSession(session.id).catch(() => {});
    this.end('otherTab');
  };

  private handlePageHide = (event: PageTransitionEvent): void => {
    const { session } = this.snap;
    // One that is kept may come back as it was.
    if (session && !event.persisted) leaveSharedSession(session.id, { keepalive: true }).catch(() => {});
  };
}
