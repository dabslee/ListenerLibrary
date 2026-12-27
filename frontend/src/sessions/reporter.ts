// Tells the server what the host of a shared session plays, for the guests'
// players: at once when that changes, and every few seconds, which is also
// what keeps the session open.

import { ApiError } from '../api/client';
import { reportSharedSession } from '../api/endpoints';
import type { HostedSession, SharedState } from '../api/types';

export const HEARTBEAT_MS = 5000;
const CHECK_MS = 1000;
const RETRY_MS = 2000;
/** Seconds from where the last report says the audio is by now, from which it was moved (or got stuck). */
const MOVED = 0.75;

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

const isMoved = (from: SharedState, to: SharedState) => {
  const since = from.is_playing ? ((to.recorded_at - from.recorded_at) / 1000) * from.playback_rate : 0;
  return Math.abs(to.position - from.position - since) > MOVED;
};

export class SessionReporter {
  private sent: { state: SharedState; at: number } | null = null;
  private retryAt = 0;
  private inFlight: AbortController | null = null;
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
    this.inFlight?.abort();
    window.removeEventListener('pagehide', this.handlePageHide);
    window.removeEventListener('pageshow', this.handlePageShow);
  }

  /** Call it whenever something may have changed. */
  check = (): void => {
    if (this.stopped || this.leaving || this.inFlight) return;
    const now = Date.now();
    if (now < this.retryAt) return;
    const state = this.read();
    if (this.sent) {
      const { state: last, at } = this.sent;
      const same =
        (['track_id', 'next_track_id', 'playlist_id', 'is_playing', 'playback_rate'] as const).every((k) => state[k] === last[k]) &&
        (['up_next_ids', 'rest_ids'] as const).every((k) => String(state[k]) === String(last[k]));
      if (same && now - at < HEARTBEAT_MS && !isMoved(last, state)) return;
    }
    void this.send(state, now);
  };

  private async send(state: SharedState, now: number): Promise<void> {
    const controller = new AbortController();
    this.inFlight = controller;
    // A connection that passes nothing never fails by itself.
    const timeout = setTimeout(() => controller.abort(), 2 * HEARTBEAT_MS);
    try {
      const { session } = await reportSharedSession(this.id, this.client, state, { signal: controller.signal });
      this.sent = { state, at: now };
      if (!this.stopped) this.onSession(session);
    } catch (err) {
      this.retryAt = Date.now() + RETRY_MS;
      if (!this.stopped && err instanceof ApiError && err.status === 404) {
        this.stop();
        this.onOver();
      }
    } finally {
      clearTimeout(timeout);
      this.inFlight = null;
    }
    // What changed meanwhile.
    this.check();
  }

  private handlePageHide = (): void => {
    this.leaving = true;
    this.inFlight?.abort();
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
