import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type { HostedSession, SharedState } from '../api/types';
import { HEARTBEAT_MS, SessionReporter, takeKeptSession } from './reporter';

vi.mock('../api/endpoints', () => ({ reportSharedSession: vi.fn() }));
import { reportSharedSession } from '../api/endpoints';

const session: HostedSession = { id: 7, client: 'tab', members: [] };
let state: SharedState;
let since: number;
const read = () => ({ ...state, position: state.position + (state.is_playing ? (Date.now() - since) / 1000 : 0), recorded_at: Date.now() });
const reports = () => vi.mocked(reportSharedSession).mock.calls.map((call) => call[2] as SharedState);
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

let reporter: SessionReporter;
const onOver = vi.fn();

beforeEach(async () => {
  vi.useFakeTimers();
  since = Date.now();
  state = { track_id: 1, next_track_id: 2, playlist_id: null, up_next_ids: [], rest_ids: [2], position: 10, is_playing: true, playback_rate: 1, recorded_at: 0 };
  vi.mocked(reportSharedSession).mockResolvedValue({ session, server_time_ms: 0 });
  reporter = new SessionReporter(7, 'tab', read, () => {}, onOver);
  await pass(0);
});

afterEach(() => {
  reporter.stop();
  vi.useRealTimers();
  vi.clearAllMocks();
  sessionStorage.clear();
});

describe('SessionReporter', () => {
  it('reports at once, and then every few seconds', async () => {
    expect(reports()).toHaveLength(1);
    await pass(HEARTBEAT_MS - 1000);
    expect(reports()).toHaveLength(1);
    await pass(1000);
    expect(reports()).toHaveLength(2);
    expect(reports()[1].position).toBeCloseTo(15);
  });

  it('reports changes and jumps right away', async () => {
    state.is_playing = false;
    reporter.check();
    await pass(0);
    expect(reports()).toHaveLength(2);
    state.position = 90;
    await pass(1000);
    expect(reports()).toHaveLength(3);
    expect(reports()[2]).toMatchObject({ position: 90, is_playing: false });
  });

  it('reports a queue that changed, but not an equal one', async () => {
    state.rest_ids = [2];
    reporter.check();
    await pass(0);
    expect(reports()).toHaveLength(1);
    state.up_next_ids = [9];
    reporter.check();
    await pass(0);
    state.rest_ids = [2, 3];
    reporter.check();
    await pass(0);
    expect(reports().map((r) => [r.up_next_ids, r.rest_ids])).toEqual([[[], [2]], [[9], [2]], [[9], [2, 3]]]);
  });

  it('sends what changed during a report after it', async () => {
    let done = (_: { session: HostedSession; server_time_ms: number }) => {};
    vi.mocked(reportSharedSession).mockReturnValueOnce(new Promise((resolve) => (done = resolve)));
    state.track_id = 2;
    reporter.check();
    state.track_id = 3;
    reporter.check();
    expect(reports()).toHaveLength(2);
    done({ session, server_time_ms: 0 });
    await pass(0);
    expect(reports().map((r) => r.track_id)).toEqual([1, 2, 3]);
  });

  it('reports soon when the audio began later than it seemed to', async () => {
    state.track_id = 2;
    state.position = 0;
    since = Date.now();
    reporter.check();
    await pass(400);
    // Only now is it loaded.
    since = Date.now();
    await pass(1000);
    expect(reports()).toHaveLength(3);
    expect(reports()[2].position).toBeCloseTo(0.6, 0);
    await pass(3000);
    expect(reports()).toHaveLength(3);
  });

  it('does not wait for a slow report when something else is true by now', async () => {
    vi.mocked(reportSharedSession).mockReturnValueOnce(new Promise(() => {}));
    await pass(HEARTBEAT_MS);
    expect(reports()).toHaveLength(2);
    await pass(500);
    state.is_playing = false;
    reporter.check();
    await pass(0);
    expect(reports()).toHaveLength(3);
    expect(reports()[2].is_playing).toBe(false);
  });

  it('tells the time by the server\'s clock', async () => {
    vi.mocked(reportSharedSession).mockImplementation(async () => ({ session, server_time_ms: Date.now() + 60_000 }));
    state.track_id = 2;
    reporter.check();
    await pass(0);
    state.track_id = 3;
    reporter.check();
    expect(reports().at(-1)!.recorded_at).toBe(Date.now() + 60_000);
  });

  it('tries again after an error, and stops when the session is over', async () => {
    vi.mocked(reportSharedSession).mockRejectedValueOnce(new TypeError('offline'));
    state.track_id = 2;
    reporter.check();
    await pass(3000);
    expect(reports()).toHaveLength(3);
    expect(onOver).not.toHaveBeenCalled();
    vi.mocked(reportSharedSession).mockRejectedValueOnce(new ApiError(404, 'over'));
    await pass(HEARTBEAT_MS + 1000);
    expect(onOver).toHaveBeenCalledOnce();
    await pass(3 * HEARTBEAT_MS);
    expect(reports()).toHaveLength(4);
  });

  it('is kept over a reload, but not for a second tab', async () => {
    expect(takeKeptSession()).toBeNull();
    window.dispatchEvent(new Event('pagehide'));
    expect(reportSharedSession).toHaveBeenLastCalledWith(7, 'tab', { leaving: true }, { keepalive: true });
    await pass(2 * HEARTBEAT_MS);
    expect(reports()).toHaveLength(2);
    expect(takeKeptSession()).toEqual({ id: 7, client: 'tab' });
    expect(takeKeptSession()).toBeNull();
    // Or it comes back from the back/forward cache.
    window.dispatchEvent(new Event('pageshow'));
    await pass(0);
    expect(reports()).toHaveLength(3);
  });
});
