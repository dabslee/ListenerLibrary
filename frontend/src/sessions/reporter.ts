// Tells the server what the host of a shared session plays, for the guests'
// players: at once when that changes, and every few seconds, which is also
// what keeps the session open.

import { ApiError } from '../api/client';
import { reportSharedSession } from '../api/endpoints';
import type { HostedSession, SharedState } from '../api/types';
import { ServerClock } from './clock';

export const HEARTBEAT_MS = 5000;
const CHECK_MS = 1000;
/** After an error, and after another. */
const RETRY_SOON_MS = 500;
const RETRY_MS = 2000;
/** Seconds from where the last report says the audio is by now, from which it was moved (or got stuck). */
const MOVED = 0.75;
/** Soon after a change it is less, as the audio only begins once it is loaded; but not many reports a second. */
const SETTLING_MS = 5000;
const MOVED_SETTLING = 0.15;
const SETTLING_GAP_MS = 500;
/** A report that takes longer than this doesn't hold up one of a change. */
const SLOW_MS = 300;

const KEY = 'll-shared-session';

interface Kept {
  id: number;
  client: string;
}

/**
 * The session this tab had open when its page was closed: it goes on when that
 * was a reload. Only kept between the two, so that a tab that is duplicated
 * doesn't have it, too.
 */
export function takeKeptSession(): Kept | null {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Kept | null;
    sessionStorage.removeItem(KEY);
    return kept;
  } catch {
    return null;
  }
}

function keepSession(kept: Kept): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    /* it ends with the page, then */
  }
}

/** By how much it was. */
const moved = (from: SharedState, to: SharedState) => {
  const since = from.is_playing ? ((to.recorded_at - from.recorded_at) / 1000) * from.playback_rate : 0;
  return Math.abs(to.position - from.position - since);
};

const isSame = (a: SharedState, b: SharedState) =>
  (['track_id', 'next_track_id', 'playlist_id', 'is_playing', 'playback_rate'] as const).every((k) => a[k] === b[k]) &&
  (['up_next_ids', 'rest_ids'] as const).every((k) => String(a[k]) === String(b[k]));

export class SessionReporter {
  /** The last report that arrived, and the one on its way. */
  private sent: { state: SharedState; at: number } | null = null;
  private sending: { state: SharedState; at: number; controller: AbortController } | null = null;
  /** The last report of a change. */
  private changedAt = 0;
  private retryAt = 0;
  private hasFailed = false;
  private clock = new ServerClock();
  private stopped = false;
  private leaving = false;
  private timer: ReturnType<typeof setInterval>;

  constructor(
    private id: number,
    private client: string,
    private read: () => SharedState,
    private onSession: (session: HostedSession) => void,
    /** It is over: it was closed elsewhere, or the server couldn't be reached for too long. */
    private onOver: () => void,
  ) {
    this.timer = setInterval(this.check, CHECK_MS);
    window.addEventListener('pagehide', this.handlePageHide);
    window.addEventListener('pageshow', this.handlePageShow);
    this.check();
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
    this.sending?.controller.abort();
    window.removeEventListener('pagehide', this.handlePageHide);
    window.removeEventListener('pageshow', this.handlePageShow);
  }

  /** Call it whenever something may have changed. */
  check = (): void => {
    if (this.stopped || this.leaving) return;
    const now = Date.now();
    if (now < this.retryAt) return;
    const read = this.read();
    const state = { ...read, recorded_at: this.clock.now() ?? read.recorded_at };
    const { sending } = this;
    if (sending) {
      // One at a time, unless it takes long and something else is true by now. The server goes by recorded_at.
      if (now - sending.at < SLOW_MS || !this.isChange(sending.state, state)) return;
      this.sending = null;
      sending.controller.abort();
      this.changedAt = now;
    } else if (this.sent) {
      const { state: last, at } = this.sent;
      const isSettling = now - this.changedAt < SETTLING_MS && now - at >= SETTLING_GAP_MS;
      if (this.isChange(last, state)) this.changedAt = now;
      else if (now - at < HEARTBEAT_MS && !(isSettling && moved(last, state) > MOVED_SETTLING)) return;
    } else {
      this.changedAt = now;
    }
    void this.send(state, now);
  };

  private isChange(from: SharedState, to: SharedState): boolean {
    return !isSame(from, to) || moved(from, to) > MOVED;
  }

  private async send(state: SharedState, now: number): Promise<void> {
    const controller = new AbortController();
    const sending = (this.sending = { state, at: now, controller });
    // A connection that passes nothing never fails by itself.
    const timeout = setTimeout(() => controller.abort(), 2 * HEARTBEAT_MS);
    try {
      const { session, server_time_ms } = await reportSharedSession(this.id, this.client, state, { signal: controller.signal });
      this.clock.sample(now, Date.now(), server_time_ms);
      if (sending !== this.sending) return;
      this.sent = { state, at: now };
      this.hasFailed = false;
      if (!this.stopped) this.onSession(session);
    } catch (err) {
      // Another one took its place.
      if (sending !== this.sending) return;
      this.retryAt = Date.now() + (this.hasFailed ? RETRY_MS : RETRY_SOON_MS);
      this.hasFailed = true;
      if (!this.stopped && err instanceof ApiError && err.status === 404) {
        this.stop();
        this.onOver();
      }
    } finally {
      clearTimeout(timeout);
      if (sending === this.sending) this.sending = null;
    }
    // What changed meanwhile.
    this.check();
  }

  private handlePageHide = (): void => {
    this.leaving = true;
    this.sending?.controller.abort();
    keepSession({ id: this.id, client: this.client });
    reportSharedSession(this.id, this.client, { leaving: true }, { keepalive: true }).catch(() => {});
  };

  /** Back from the back/forward cache. */
  private handlePageShow = (): void => {
    if (!this.leaving) return;
    takeKeptSession();
    this.leaving = false;
    this.sent = null;
    this.retryAt = 0;
    this.check();
  };
}
