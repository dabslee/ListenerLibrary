// Pure decision logic for the player, kept free of React and the DOM so it
// can be unit-tested (logic.test.ts). PlayerEngine (engine.ts) wires these
// into the <audio> element and the sync loop.

import type { PlaybackState, PlaybackUpdate } from '../api/types';
import type { SyncRecord } from '../offline/db';
import { formatTime } from '../lib/format';
import { isSpoken } from '../lib/media';
import type { PlayableTrack } from './context';

// --- timing constants (docs/react-port.md "Client rules") ---

/** Local IndexedDB capture while playing. */
export const LOCAL_SAVE_INTERVAL_MS = 1000;
/** Server heartbeat while playing. */
export const SERVER_POST_INTERVAL_MS = 5000;
/** Poll while the page is visible and this device is idle. */
export const POLL_VISIBLE_MS = 5000;
/** Poll results this soon after a local action are ignored (they may predate our write). */
export const LOCAL_ACTION_GUARD_MS = 2000;
/** A device counts as "just acted on" (and so may POST, e.g. on pagehide) for this long. */
export const ACTIVE_WINDOW_MS = 10000;
/**
 * A remote "playing" report older than this is treated as paused: its tab
 * was closed or killed without saying so. Matches the server's
 * ACTIVE_DEVICE_WINDOW; a playing device reports every 5 s.
 */
export const REMOTE_STALE_MS = 30000;
/** Tracks this close to the end restart from the beginning. */
export const NEAR_END_SECONDS = 10;
/** Play/pause/seek/shuffle POSTs are coalesced over this delay (e.g. dragging the seek bar). */
export const POST_DEBOUNCE_MS = 250;
/**
 * After a report failed (server down, deploy, captive portal: navigator.onLine
 * stays true, so no 'online' event), unsynced records are replayed on the next
 * successful request, at most this often.
 */
export const REPLAY_RETRY_MS = 30000;
/** A clock-offset sample is replaced by a slower (less precise) one only after this long. */
export const CLOCK_RESAMPLE_MS = 60000;

// --- start positions ---

/** Reset to the start if the track is finished or very close to the end. */
export function applyNearEndRestart(position: number, duration: number): number {
  if (!isFinite(position) || position < 0) return 0;
  if (duration && duration > 0 && duration - position <= NEAR_END_SECONDS) return 0;
  return position;
}

/** A podcast or audiobook track played (nearly) to its end. */
export function isFinished(position: number, duration: number): boolean {
  return duration > 0 && position > 0 && duration - position <= NEAR_END_SECONDS;
}

/**
 * Where to load a saved state that stopped at the very end: back at the
 * start, since playing from the end would end again at once. (Unlike
 * applyNearEndRestart, a pause a few seconds before the end is kept.)
 */
export function restartIfEnded(position: number, duration: number): number {
  return duration > 0 && duration - position < 1 ? 0 : position;
}

/**
 * Where a track starts when the user plays it. `override` is the locally
 * captured podcast progress, fresher than what the page was rendered with;
 * `exact` skips it (deliberate seeks such as a transcript search hit), and
 * leads to the last seconds, too, as seeking within a track does.
 */
export function resolveStartPosition(
  track: Pick<PlayableTrack, 'type' | 'duration' | 'position'>,
  opts: { position?: number; exact?: boolean; override?: number | null } = {},
): number {
  let position = opts.position ?? track.position ?? 0;
  if (!opts.exact && isSpoken(track.type) && opts.override != null) position = opts.override;
  if (opts.exact && opts.position != null && isFinite(position)) return Math.max(0, position);
  return applyNearEndRestart(position, track.duration);
}

/** A podcast position this device captured, adopted or has queued offline. */
export interface PositionOverride {
  position: number;
  /** Capture time (server clock, as sent as recorded_at). */
  recordedAt: number;
  /** The server has (or had) this position: it is not progress only this device knows about. */
  synced: boolean;
}

/**
 * The best-known position for a podcast, given this device's override and
 * the server value a page was rendered with.
 *
 * - When the server value carries its recorded_at, newest wins.
 * - An unsynced override is progress the server hasn't seen: it wins.
 * - A synced override wins while no other device has been active since it
 *   was recorded: then the server can't have anything newer, and pages may
 *   have been rendered before it (an SPA page stays mounted for hours).
 * - Otherwise another device may have moved on since. Neither value is known
 *   to be fresh (the page may be older still), so take the further one:
 *   podcasts are mostly listened to forward, and this never rolls back
 *   progress made elsewhere when the page data has it.
 */
export function pickPodcastPosition(
  override: PositionOverride | undefined,
  server: { position: number; recordedAtMs?: number | null },
  otherDeviceActivityMs: number,
): number {
  if (!override) return server.position;
  if (server.recordedAtMs != null) return override.recordedAt > server.recordedAtMs ? override.position : server.position;
  if (!override.synced || override.recordedAt >= otherDeviceActivityMs) return override.position;
  return Math.max(override.position, server.position);
}

/**
 * This device's clock relative to the server's, from one request/response
 * pair: the server's time is assumed to be taken halfway through the round
 * trip, so the estimate is good to ±rttMs/2.
 */
export interface ClockEstimate {
  /** Add to Date.now() to get server time. */
  offsetMs: number;
  rttMs: number;
  /** Local time of the sample. */
  atMs: number;
}

/**
 * Fold a new sample into the estimate. The most precise (shortest round
 * trip) sample is kept; a less precise one replaces it once the kept one is
 * CLOCK_RESAMPLE_MS old (drift) or when the two can't both be right (the
 * device clock was changed).
 */
export function updateClockEstimate(
  prev: ClockEstimate | null,
  sentAtMs: number,
  receivedAtMs: number,
  serverTimeMs: number,
): ClockEstimate | null {
  if (!isFinite(serverTimeMs) || serverTimeMs <= 0 || receivedAtMs < sentAtMs) return prev;
  const rttMs = receivedAtMs - sentAtMs;
  const sample = { offsetMs: serverTimeMs - (sentAtMs + receivedAtMs) / 2, rttMs, atMs: receivedAtMs };
  if (!prev || rttMs <= prev.rttMs || receivedAtMs - prev.atMs >= CLOCK_RESAMPLE_MS) return sample;
  const disagree = Math.abs(sample.offsetMs - prev.offsetMs) > (rttMs + prev.rttMs) / 2 + 1;
  return disagree ? sample : prev;
}

/**
 * Start position when restoring a state on page load. This device's own
 * state keeps the old behavior (podcasts resume, songs restart at 0); a
 * state taken over from another device resumes where that device was, so
 * "pause on the phone, open the laptop" carries on.
 */
export function restoreStartPosition(
  type: PlayableTrack['type'],
  position: number,
  fromOtherDevice: boolean,
): number {
  if (!isFinite(position) || position < 0) return 0;
  if (fromOtherDevice || isSpoken(type)) return position;
  return 0;
}

// --- queue ---

export interface Queue {
  original: PlayableTrack[];
  shuffled: PlayableTrack[];
  /** The current play order: `original` or `shuffled`. */
  queue: PlayableTrack[];
  index: number;
}

export const EMPTY_QUEUE: Queue = { original: [], shuffled: [], queue: [], index: -1 };

/**
 * Build the play queue for a playlist. The shuffled order is computed once
 * here and kept when shuffle is toggled, as the old player did. `index` is
 * -1 when the start track isn't in the list (e.g. removed since).
 */
export function buildQueue(
  tracks: readonly PlayableTrack[],
  shuffle: boolean,
  startTrackId: number | null,
  shuffleFn: (items: readonly PlayableTrack[]) => PlayableTrack[],
): Queue {
  const original = [...tracks];
  const shuffled = shuffleFn(original);
  const queue = shuffle ? shuffled : original;
  const index = startTrackId == null ? (queue.length ? 0 : -1) : queue.findIndex((t) => t.id === startTrackId);
  return { original, shuffled, queue, index };
}

/** Switch between the original and shuffled order, keeping the current track. */
export function toggleQueueOrder(q: Queue, shuffle: boolean, currentTrackId: number | null): Queue {
  if (!q.original.length) return q;
  const queue = shuffle ? q.shuffled : q.original;
  const index = currentTrackId == null ? q.index : queue.findIndex((t) => t.id === currentTrackId);
  return { ...q, queue, index };
}

export function hasPrev(queueLength: number, index: number): boolean {
  return queueLength > 0 && index > 0;
}

/** As before, a current track missing from the queue (index -1) can still step to the first item. */
export function hasNext(queueLength: number, index: number): boolean {
  return queueLength > 0 && index < queueLength - 1;
}

export type RepeatMode = 'off' | 'all' | 'one';

/** What decides whether "next" goes anywhere. */
export interface NextInput {
  queue: readonly PlayableTrack[];
  index: number;
  /** Tracks the user queued by hand; they play before the playlist goes on. */
  upNext: readonly PlayableTrack[];
  repeat: RepeatMode;
  /** A hand-queued track is playing, so `index` is one to go back to. */
  playingQueued?: boolean;
}

/** The queue index "next" moves to, or null at the end. Repeat-all wraps around (music only). */
export function nextIndex({ queue, index, repeat, playingQueued }: Omit<NextInput, 'upNext'>): number | null {
  if (hasNext(queue.length, index)) return index + 1;
  return repeat === 'all' && queue.length > (playingQueued ? 0 : 1) && !isSpoken(queue[0].type) ? 0 : null;
}

export function canGoNext(s: NextInput): boolean {
  return s.upNext.length > 0 || nextIndex(s) !== null;
}

/** `items` with the track `id` moved to the front (so a shuffle starts with the track picked). */
export function startWith(items: readonly PlayableTrack[], id: number | null | undefined): PlayableTrack[] {
  const first = items.find((t) => t.id === id);
  return first ? [first, ...items.filter((t) => t !== first)] : [...items];
}

/** The track of a playlist that was played last, or -1. */
export function lastPlayedIndex(items: ReadonlyArray<{ last_played?: string | null }>): number {
  let latest = -1;
  items.forEach((t, i) => {
    if (t.last_played && (latest < 0 || t.last_played > items[latest].last_played!)) latest = i;
  });
  return latest;
}

/**
 * Where to pick a podcast or audiobook playlist up again: the track played
 * last or, once that is finished, the next one. Tracks marked as played
 * without having been played are skipped; ones heard before aren't, so a
 * book can be listened to again. Null when nothing has been played yet, or
 * nothing is left. `latest` is for when more is known than `items` say: the
 * track in the player. (The server's _next_chapter follows the same rule.)
 */
export function resumeIndex(
  items: ReadonlyArray<{ last_played: string | null; duration: number }>,
  positionOf: (index: number) => number,
  latest = lastPlayedIndex(items),
): number | null {
  if (latest < 0) return null;
  const finished = (i: number) => isFinished(positionOf(i), items[i].duration);
  if (!finished(latest)) return latest;
  for (let i = latest + 1; i < items.length; i++) {
    if (items[i].last_played || !finished(i)) return i;
  }
  return null;
}

// --- cross-device sync ---

export function isOtherDevice(state: Pick<PlaybackState, 'device_id'>, deviceId: string): boolean {
  return !!state.device_id && state.device_id !== deviceId;
}

/** A state's is_playing, unless the report is too old to still be true. */
export function remoteIsPlaying(
  state: Pick<PlaybackState, 'is_playing' | 'recorded_at_ms'>,
  serverTimeMs: number,
): boolean {
  return state.is_playing && serverTimeMs - state.recorded_at_ms < REMOTE_STALE_MS;
}

export type RemoteDecision =
  | { kind: 'none' }
  /** We're playing and another device took over: pause here without posting. */
  | { kind: 'yield' }
  /** We're idle: show the newer state (no autoplay). */
  | { kind: 'adopt' };

export interface RemoteDecisionInput {
  state: PlaybackState | null;
  serverTimeMs: number;
  deviceId: string;
  /**
   * recorded_at of the newest state this device reported to the server (or,
   * right after load, its last local capture). Not every 1 s local capture:
   * a device that keeps playing must still notice a newer takeover.
   */
  lastOwnMs: number;
  /** recorded_at_ms of the newest remote state this device adopted. */
  lastAdoptedMs: number;
  localPlaying: boolean;
  /**
   * Also adopt newer states that don't name another device (legacy rows,
   * another tab of this browser). Used on first load and when the page
   * becomes visible again.
   */
  allowSameDevice?: boolean;
}

export function decideRemote(input: RemoteDecisionInput): RemoteDecision {
  const { state } = input;
  if (!state || !state.track) return { kind: 'none' };
  if (state.recorded_at_ms <= Math.max(input.lastOwnMs, input.lastAdoptedMs)) return { kind: 'none' };
  const fromOther = isOtherDevice(state, input.deviceId);
  if (!fromOther && !input.allowSameDevice) return { kind: 'none' };
  if (input.localPlaying) {
    return fromOther && remoteIsPlaying(state, input.serverTimeMs) ? { kind: 'yield' } : { kind: 'none' };
  }
  return { kind: 'adopt' };
}

/**
 * Where a reported state is now: its position plus, while it is playing,
 * the time since it was captured (measured on the server clock), clamped
 * to the track's duration when known.
 */
export function estimateRemotePosition(
  state: Pick<PlaybackState, 'position' | 'is_playing' | 'recorded_at_ms'>,
  serverTimeMs: number,
  duration: number,
): number {
  let position = state.position || 0;
  if (state.is_playing && serverTimeMs > state.recorded_at_ms) {
    position += (serverTimeMs - state.recorded_at_ms) / 1000;
  }
  return clampPosition(position, duration);
}

export function clampPosition(position: number, duration: number): number {
  if (!isFinite(position) || position < 0) return 0;
  if (duration > 0 && position > duration) return duration;
  return position;
}

/** What we know about a remote device that is playing, to tick its position locally. */
export interface RemoteBase {
  /** Estimated position at `atMs`. */
  position: number;
  /** The position the remote last reported. */
  reported: number;
  /** Local clock time `position` refers to. */
  atMs: number;
  /** How old the remote's report already was at `atMs`. */
  reportAgeMs: number;
}

/**
 * The remote device's estimated position now. Once its last report is
 * older than REMOTE_STALE_MS (no heartbeat: tab closed, phone killed) it is
 * `stale` and the last reported position is the best guess.
 */
export function tickRemote(base: RemoteBase, nowMs: number, duration: number): { position: number; stale: boolean } {
  const elapsed = Math.max(0, nowMs - base.atMs);
  if (base.reportAgeMs + elapsed >= REMOTE_STALE_MS) {
    return { position: clampPosition(base.reported, duration), stale: true };
  }
  return { position: clampPosition(base.position + elapsed / 1000, duration), stale: false };
}

/**
 * What the 1 s sync tick should do. While playing, every heartbeat first
 * reads the server state and only then reports ours: a device that has
 * been playing for a while must notice that another device took over
 * before its next report would take the state back. Idle devices poll
 * while visible and stay quiet while hidden.
 */
export function syncAction(
  visible: boolean,
  playing: boolean,
  sinceLastPostMs: number,
  sinceLastPollMs: number,
): 'heartbeat' | 'poll' | null {
  if (playing) return sinceLastPostMs >= SERVER_POST_INTERVAL_MS ? 'heartbeat' : null;
  if (visible && sinceLastPollMs >= POLL_VISIBLE_MS) return 'poll';
  return null;
}

/**
 * Poll results are ignored while one of our POSTs is in flight (or queued),
 * or when a local action happened shortly before (or during) the poll: the
 * response may not include our write yet.
 */
export function shouldIgnorePoll(postsPending: number, lastLocalActionAt: number, pollStartedAt: number): boolean {
  return postsPending > 0 || lastLocalActionAt > pollStartedAt - LOCAL_ACTION_GUARD_MS;
}

/** The newer of the cloud state and this device's last local capture (as on the old player). */
export function pickRestoreSource(
  cloudRecordedAtMs: number | null,
  local: { recordedAt: number; hasTrack: boolean } | null,
): 'cloud' | 'local' | null {
  if (local && local.hasTrack && local.recordedAt > (cloudRecordedAtMs ?? 0)) return 'local';
  return cloudRecordedAtMs != null ? 'cloud' : null;
}

/**
 * The POST body that replays an IndexedDB record captured while offline.
 * Podcast records only touch per-podcast progress; replayed states never
 * claim to be playing (they describe the past). null = nothing to send.
 */
export function replayBody(record: SyncRecord, device: { device_id: string; device_name: string }): PlaybackUpdate | null {
  if (record.key.startsWith('podcast:')) {
    const r = record as Extract<SyncRecord, { trackId: number }>;
    if (r.trackId == null) return null;
    return { track_id: r.trackId, position: r.position, recorded_at: r.recordedAt, podcast_only: true, ...(r.markOnly ? { mark_only: true } : {}) };
  }
  const r = record as Extract<SyncRecord, { key: 'playbackState' }>;
  if (!r.track || r.track.id == null) return null;
  return {
    track_id: r.track.id,
    position: r.position,
    playlist_id: r.playlist ? r.playlist.id : null,
    shuffle: !!r.shuffle,
    recorded_at: r.recordedAt,
    is_playing: false,
    ...device,
  };
}

/** A replayed record that failed with one of these is dropped; anything else stays queued. */
export function isPermanentReplayFailure(status: number): boolean {
  return status === 404 || status === 400;
}

// --- display helpers ---

/** Icon URLs from old templates could be the strings "None"/"null". */
export function cleanIconUrl(url: string | null | undefined): string {
  return url && url !== 'None' && url !== 'null' ? url : '';
}

/** Page title while a track is loaded (as the old player set it). */
export function documentTitleFor(track: Pick<PlayableTrack, 'name' | 'artist'> | null): string {
  return track ? `${track.name} - ${track.artist || 'ListenerLibrary'}` : 'ListenerLibrary';
}

/** Duration to display: the element's own once known (it drives the seek bar), else the server value. */
export function displayDuration(elementDuration: number, trackDuration: number | undefined): number {
  if (isFinite(elementDuration) && elementDuration > 0) return elementDuration;
  return trackDuration || 0;
}

/** Sleep-timer countdown, "m:ss" (minutes not wrapped into hours, as before). */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

/**
 * Focused elements (or their ancestors) that handle keys themselves: listbox
 * options, menu items, sliders, tabs, and dnd-kit sortable handles (Space
 * starts a keyboard drag, arrows move it).
 *
 * Not role="button": track rows take focus when clicked but only activate on
 * Enter, so Space and the arrows there stay the player shortcuts, as on the
 * old pages (whose rows never took focus). A role="button" element that does
 * handle Space (the sleep-timer badge, transcript lines) calls
 * preventDefault, which shouldHandleShortcut respects.
 */
export const SHORTCUT_EXCLUDED_SELECTOR =
  '[role="option"],[role="menuitem"],[role="slider"],[role="tab"],[aria-roledescription]';

/**
 * Keyboard shortcuts are ignored while typing or when a control has focus, as
 * before, and when something else already handled the key (preventDefault).
 */
export function shouldHandleShortcut(
  event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'altKey'> & { defaultPrevented?: boolean },
  activeTagName: string | null,
  activeIsEditable = false,
  activeIsWidget = false,
): boolean {
  if (event.defaultPrevented) return false;
  if (activeIsEditable || activeIsWidget) return false;
  if (activeTagName && ['input', 'select', 'textarea', 'button'].includes(activeTagName.toLowerCase())) return false;
  return !(event.metaKey || event.ctrlKey || event.altKey);
}

// --- audio error diagnostics ---

export interface AudioDiagnosticsInput {
  now: Date;
  error: { code: number; message?: string } | null;
  track: Pick<PlayableTrack, 'id' | 'name'> | null;
  src: string;
  currentTime: number;
  duration: number;
  buffered: Array<[number, number]>;
  readyState: number;
  networkState: number;
  paused: boolean;
  online: boolean;
  visibility: string;
  serviceWorker: boolean;
  userAgent: string;
}

const MEDIA_ERROR_NAMES: Record<number, string> = {
  1: 'MEDIA_ERR_ABORTED',
  2: 'MEDIA_ERR_NETWORK',
  3: 'MEDIA_ERR_DECODE',
  4: 'MEDIA_ERR_SRC_NOT_SUPPORTED',
};

/** Diagnostic dump for intermittent stream failures, to read alongside the browser's Network tab. */
export function formatAudioDiagnostics(d: AudioDiagnosticsInput): string {
  const err = d.error;
  const buffered = d.buffered.map(([s, e]) => `${formatTime(s)}-${formatTime(e)}`).join(', ');
  return [
    `time:          ${d.now.toISOString()}`,
    `error:         ${err ? `${err.code} ${MEDIA_ERROR_NAMES[err.code] || ''}` : 'none'}`,
    `message:       ${(err && err.message) || '(none)'}`,
    `track:         ${d.track ? `${d.track.id} "${d.track.name}"` : '(none)'}`,
    `src:           ${d.src}`,
    `position:      ${formatTime(d.currentTime)} of ${formatTime(d.duration)}`,
    `buffered:      ${buffered || '(nothing)'}`,
    `readyState:    ${d.readyState}`,
    `networkState:  ${d.networkState}`,
    `paused:        ${d.paused}`,
    `online:        ${d.online}`,
    `page visible:  ${d.visibility}`,
    `svc worker:    ${d.serviceWorker ? 'controlling' : 'none'}`,
    `user agent:    ${d.userAgent}`,
  ].join('\n');
}
