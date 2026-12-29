// Plays what the host of a shared session plays, at the same place. It has an
// <audio> element of its own, so that the user's own player (player/engine.ts)
// keeps what it had for when they leave.
//
// The host's player reports where it is; from that and the time since (on the
// server's clock) follows where it is now. Every correction can be heard, so
// there is one only for a difference that lasts: a small one is made up for by
// playing a little faster or slower for a while, others by a jump.

import { ApiError } from '../api/client';
import { getSharedSession, joinSharedSession, leaveSharedSession, sendSessionCommand } from '../api/endpoints';
import type { JoinedSession, SessionAction } from '../api/types';
import type { PlayableTrack, PlayerTime } from '../player/context';
import { TAB_ID } from '../player/device';
import { displayDuration } from '../player/logic';
import { ServerClock } from './clock';

/** Between two questions, when the server doesn't hold them back until there is something new. */
export const POLL_MS = 2000;
/** The server holds them back for up to 8 seconds. */
const POLL_TIMEOUT_MS = 12_000;
/** An answer that took this long was held back. */
const HELD_MS = 1000;
/** Seconds between two reports in a row and where the host should be by now, from which it is somewhere else.
 *  Less, or only one, may just be how exactly its browser tells. (For one, it takes JUMP_AT.) */
const MOVED = 0.75;
/** After the host went somewhere or on to another track, its latest report is the best: its player had to load, too. */
const SETTLING_MS = 4000;
/** Then it is what most of the latest ones say. */
const REPORTS_KEPT = 9;
/** Seconds off that take a jump, that are worth making up for soon after a change, and later. */
const JUMP_AT = 1.5;
const NUDGE_SOON = 0.2;
const NUDGE_LATER = 0.35;
/** When the host moved, less than this isn't worth a jump. */
const NEAR = 0.4;
/** How much faster or slower to play to make up for something, and for more than NUDGE_FAST_AT seconds. */
const NUDGE = 0.04;
const NUDGE_FAST = 0.08;
const NUDGE_FAST_AT = 0.6;
/** After that, only a change of the host's is reason enough for another for a while. */
const NUDGE_GAP_MS = 15_000;
/** How many times to look where this player is (a few times a second) before a correction. */
const LOOKS = 6;
/** Between two jumps to catch up. It doubles while they don't help. */
const JUMP_GAP_MS = 3000;
const JUMP_GAP_MAX_MS = 60_000;
/** Seconds that a jump into what isn't loaded yet costs, until it is known, and at most. */
const LEAD = 0.3;
const LEAD_MAX = 5;
/** How long before its end (seconds) the host's track is as good as over. */
const NEAR_END = 8;
/** How long what was pressed here holds against reports that say otherwise: they may be from before the host's
 *  player did it. And how close (seconds) they have to be to say the same. */
const WISH_MS = 4000;
const WISH_NEAR = 2;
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

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

const NOTHING: Anchor = { track: null, position: 0, atMs: 0, playing: false, rate: 1 };
const IDLE: FollowerSnapshot = { session: null, track: null, isPlaying: false, blocked: false, failed: false };

export class SessionFollower {
  private snap = IDLE;
  private anchor = NOTHING;
  private clock = new ServerClock();
  /** Where the latest reports say the host's track began (seconds, server clock), and since when they say so. */
  private began: number[] = [];
  private movedAt = 0;
  /** The last report was off by more than MOVED. */
  private strayed = false;
  /** The track that ended here before the host's did. */
  private aheadOf: number | null = null;
  /** Until when the anchor is what was pressed here, rather than a report. */
  private wishedUntil = 0;
  /** The next correction is a jump, however small. */
  private jumpNext = false;
  private jumpedAt = 0;
  private jumpGap = JUMP_GAP_MS;
  /** What a jump into what isn't loaded costs, and how far ahead the last one went, until that is known. */
  private lead = LEAD;
  private led: number | null = null;
  /** How far off this player was the last times it was looked at. */
  private looks: number[] = [];
  /** Ends playing faster or slower. */
  private nudge: ReturnType<typeof setTimeout> | undefined;
  private nudgedAt = 0;
  /** The browser or the system stopped the sound: it doesn't come back without a tap. */
  private needsTap = false;
  private loadedAt = 0;
  private failures = 0;
  /** The question that isn't answered yet. */
  private polling: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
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
    this.pollIn(session.version ? 0 : POLL_MS);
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
    this.pollNow();
  };

  /** Press something on the host's player, for who may. It is heard here at once. */
  async control(action: SessionAction, value: number | null = null): Promise<void> {
    const { session, track } = this.snap;
    if (!session?.can_control) return;
    const { run } = this;
    if (action === 'play') this.needsTap = false;
    this.wish(action, value ?? 0);
    try {
      await sendSessionCommand(session.id, { action, value, track_id: track?.id ?? null });
    } catch (err) {
      if (run !== this.run) return;
      // Back to what the host does. Without a version, the answer doesn't wait for something new.
      this.wishedUntil = 0;
      this.update({ session: { ...this.snap.session!, version: undefined } });
      this.pollNow();
      throw err;
    }
  }

  /** The play button, for who may control: it says what is heard here. */
  toggle(): Promise<void> {
    if (this.snap.isPlaying) return this.control('pause');
    if (!this.anchor.playing) return this.control('play');
    this.listen();
    return Promise.resolve();
  }

  private wish(action: SessionAction, value: number): void {
    const { track } = this.anchor;
    // What the host's player goes on to is its own to tell.
    if (!track || action === 'next' || action === 'prev') return;
    const now = this.expected();
    const position = action === 'seek' ? value : action === 'skip' ? now + value : now;
    const next: Anchor = {
      track,
      position: Math.max(0, Math.min(position, track.duration || Infinity)),
      atMs: this.serverNow(),
      playing: action === 'play' || (action !== 'pause' && this.anchor.playing),
      rate: action === 'rate' ? value : this.anchor.rate,
    };
    this.wishedUntil = Date.now() + WISH_MS;
    this.takeReport(next);
    this.update({ session: this.asWished(this.snap.session!) });
    this.follow();
  }

  private asWished(session: JoinedSession): JoinedSession {
    return { ...session, is_playing: this.anchor.playing, playback_rate: this.anchor.rate };
  }

  /** Whether the host's player did what was pressed here, or something else altogether. */
  private isWish(next: Anchor): boolean {
    const { track, playing, rate } = this.anchor;
    if (next.track?.id !== track?.id) return true;
    return next.playing === playing && next.rate === rate && Math.abs(this.expected(next) - this.expected()) < WISH_NEAR;
  }

  setVolume(volume: number, muted: boolean): void {
    this.audio.volume = volume;
    this.audio.muted = muted;
  }

  private stop(): void {
    this.run++;
    clearTimeout(this.timer);
    this.polling?.abort();
    this.polling = null;
    this.listenToElement(false);
    this.tabs?.close();
    this.tabs = null;
    this.clock = new ServerClock();
    this.began = [];
    this.jumpGap = JUMP_GAP_MS;
    this.led = null;
    this.endNudge();
    this.anchor = NOTHING;
    this.aheadOf = null;
    this.wishedUntil = 0;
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
    this.audio[change]('timeupdate', this.handleTimeUpdate);
    this.audio[change]('waiting', this.handleWaiting);
    document[change]('visibilitychange', this.handleVisibility);
    window[change]('online', this.handleVisibility);
    window[change]('pagehide', this.handlePageHide as EventListener);
  }

  // --- What the host does ---

  private async timed(request: () => Promise<{ session: JoinedSession; waited_ms?: number }>): Promise<JoinedSession> {
    const sentAt = Date.now();
    const { session, waited_ms } = await request();
    this.clock.sample(sentAt, Date.now(), session.server_time_ms, waited_ms);
    return session;
  }

  /** Ask what the host does. The server answers when that is something new, and then it is asked again. */
  private async poll(): Promise<void> {
    const { session: known } = this.snap;
    if (!known || this.polling) return;
    clearTimeout(this.timer);
    const controller = (this.polling = new AbortController());
    const timeout = setTimeout(() => controller.abort(), POLL_TIMEOUT_MS);
    const askedAt = Date.now();
    let next = POLL_MS;
    try {
      const session = await this.timed(() => getSharedSession(known.id, known.version, { signal: controller.signal }));
      if (controller !== this.polling) return;
      // Answered at once with nothing new: too many wait at the server.
      if (session.version && (session.version !== known.version || Date.now() - askedAt >= HELD_MS)) next = 0;
      this.apply(session);
    } catch (err) {
      if (controller !== this.polling) return;
      // Otherwise it goes on as it was until the server can be reached.
      if (err instanceof ApiError && err.status === 404) {
        this.end('over');
        return;
      }
    } finally {
      clearTimeout(timeout);
    }
    this.polling = null;
    this.pollIn(next);
  }

  private pollIn(ms: number): void {
    clearTimeout(this.timer);
    // Not by a timer when it is at once: those of a hidden tab without sound can take a minute.
    if (ms) this.timer = setTimeout(() => void this.poll(), ms);
    else void this.poll();
  }

  /** Not to wait for a question whose answer may never come (the device slept, or changed networks). */
  private pollNow(): void {
    this.polling?.abort();
    this.polling = null;
    void this.poll();
  }

  private serverNow(): number {
    return this.clock.now() ?? Date.now();
  }

  /** Where the host is now. */
  private expected(anchor = this.anchor): number {
    const { track, position, atMs, playing, rate } = anchor;
    const now = playing ? position + (Math.max(0, this.serverNow() - atMs) / 1000) * rate : position;
    return track && track.duration > 0 ? Math.min(now, track.duration) : now;
  }

  private apply(session: JoinedSession): void {
    const { track } = session;
    const next: Anchor = {
      track,
      position: session.position,
      atMs: session.recorded_at_ms,
      playing: session.is_playing && !!track,
      rate: session.playback_rate,
    };
    if (Date.now() < this.wishedUntil && !this.isWish(next)) {
      this.update({ session: this.asWished(session) });
      return;
    }
    this.wishedUntil = 0;
    this.update({ session });
    if (this.aheadOf !== null) {
      // The host is about to get where this player already is.
      if (track?.id === this.aheadOf && next.playing && this.expected(next) > track.duration - NEAR_END) return;
      this.aheadOf = null;
    }
    this.takeReport(next);
    this.follow();
  }

  private takeReport(next: Anchor): void {
    const { anchor } = this;
    const { rate, position, atMs } = next;
    const isSame = next.track?.id === anchor.track?.id;
    const moved = Math.abs(this.expected(next) - this.expected());
    const began = position / rate - atMs / 1000;
    const strays = moved > MOVED;
    const hasMoved = moved > JUMP_AT || (strays && this.strayed);
    this.strayed = strays && !hasMoved;
    if (!isSame || next.playing !== anchor.playing || rate !== anchor.rate || hasMoved) {
      this.endNudge();
      this.movedAt = Date.now();
      this.began = [];
      this.looks = [];
      this.led = null;
      // The host went elsewhere in the track, or on after a pause, rather than this player being off.
      if (isSame && (moved > JUMP_AT || !anchor.playing)) this.jumpNext = true;
    } else if (Date.now() - this.movedAt < SETTLING_MS) {
      this.began = [];
    }
    this.began = [...this.began, began].slice(-REPORTS_KEPT);
    this.anchor = next.playing ? { ...next, position: position + (median(this.began) - began) * rate } : next;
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
      // Where the host stopped, so that both go on from there.
      if (audio.readyState > 0 && Math.abs(audio.currentTime - position) > 0.05) audio.currentTime = position;
      this.jumpNext = audio.readyState === 0;
    } else {
      if (!this.nudge) this.setRate(rate);
      if (this.jumpNext) this.jump();
      if (this.needsTap) this.update({ blocked: true });
      else if (audio.paused && !audio.ended) this.play();
    }
    this.emitTime();
  }

  private load(track: PlayableTrack): void {
    const { audio } = this;
    // Going from one sound to another has no 'pause' event.
    this.update({ track, isPlaying: false, failed: this.failures > 1 });
    this.endNudge();
    this.loadedAt = Date.now();
    this.jumpNext = true;
    this.looks = [];
    this.led = null;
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

  /** Go to where the host is, or will be once that is loaded. */
  private jump(): void {
    const { audio } = this;
    if (audio.readyState === 0) return;
    this.jumpNext = false;
    this.looks = [];
    this.endNudge();
    const to = this.expected();
    // A track both begin: from its start, rather than without its first words. (Nor is it worth it for little.)
    if (Math.abs(audio.currentTime - to) <= (audio.currentTime < 0.1 ? JUMP_AT : NEAR)) return;
    // What is loaded plays at once.
    const lead = this.isLoaded(to) ? 0 : this.lead * this.anchor.rate;
    this.led = lead || null;
    this.jumpedAt = Date.now();
    audio.currentTime = Math.min(to + lead, Math.max(to, this.duration() - 0.1));
  }

  private isLoaded(position: number): boolean {
    const { buffered } = this.audio;
    for (let i = 0; i < buffered.length; i++) if (buffered.start(i) <= position && position < buffered.end(i) - 1) return true;
    return false;
  }

  /** Look how far off this player is, and do something about it once that is certain. */
  private correct(): void {
    const { audio, anchor } = this;
    if (!anchor.playing || anchor.track?.id !== this.snap.track?.id || this.jumpNext) return;
    if (audio.paused || audio.seeking || audio.readyState < 3 || this.nudge) return;
    // The host is at the end, and so is or soon will be this player.
    if (this.expected() >= this.duration() - 0.1) return;
    this.looks = [...this.looks, audio.currentTime - this.expected()].slice(-LOOKS);
    if (this.looks.length < LOOKS) return;
    const off = median(this.looks);
    if (this.led !== null) {
      this.lead = Math.min(LEAD_MAX, Math.max(0, (this.led - off) / anchor.rate));
      this.led = null;
    }
    if (Math.abs(off) > JUMP_AT) {
      if (Date.now() - this.jumpedAt < this.jumpGap) return;
      this.jumpGap = Math.min(JUMP_GAP_MAX_MS, 2 * this.jumpGap);
      this.jumpNext = true;
      this.jump();
      return;
    }
    if (Date.now() - this.jumpedAt > this.jumpGap) this.jumpGap = JUMP_GAP_MS;
    const changedAt = Math.max(this.movedAt, this.jumpedAt, this.loadedAt);
    if (this.nudgedAt > changedAt && Date.now() - this.nudgedAt < NUDGE_GAP_MS) return;
    const isSoon = Date.now() - changedAt < 2 * SETTLING_MS;
    if (Math.abs(off) < (isSoon ? NUDGE_SOON : NUDGE_LATER)) return;
    const by = Math.abs(off) > NUDGE_FAST_AT ? NUDGE_FAST : NUDGE;
    this.setRate(anchor.rate * (off > 0 ? 1 - by : 1 + by));
    this.nudge = setTimeout(this.endNudge, (Math.abs(off) / (by * anchor.rate)) * 1000);
  }

  private endNudge = (): void => {
    if (!this.nudge) return;
    clearTimeout(this.nudge);
    this.nudge = undefined;
    this.nudgedAt = Date.now();
    this.looks = [];
    this.setRate(this.anchor.rate);
  };

  private duration(): number {
    return displayDuration(this.audio.duration, this.snap.track?.duration) || Infinity;
  }

  private handleTimeUpdate = (): void => {
    this.correct();
    this.emitTime();
  };

  /** What it was off by before says nothing about after. */
  private handleWaiting = (): void => {
    this.looks = [];
  };

  private emitTime(): void {
    const { audio } = this;
    if (!this.snap.track) return;
    const waiting = audio.readyState === 0 || this.jumpNext || this.snap.blocked;
    this.onTime({ position: waiting ? this.expected() : audio.currentTime, duration: displayDuration(audio.duration, this.snap.track.duration) });
  }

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
      this.takeReport({ ...this.anchor, track: next, position: 0, atMs: this.serverNow() });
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
    if (document.visibilityState === 'visible') this.pollNow();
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
