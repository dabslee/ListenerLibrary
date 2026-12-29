// PlayerEngine against an <audio> stub that queues its events the way
// browsers do: play()/pause() only queue 'play'/'pause', and load() drops
// whatever is still queued (the HTML load algorithm removes pending media
// element tasks). The engine's sync bookkeeping is driven through its
// private heartbeat/poll methods rather than real 1 s ticks.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type { PlaybackResponse, PlaybackState, PlaybackUpdate, PlaybackUpdateResponse } from '../api/types';
import type { PlayableTrack } from './context';
import { PlayerEngine, type EngineSnapshot } from './engine';
import { POST_DEBOUNCE_MS } from './logic';

vi.mock('../api/endpoints', () => ({
  getPlayback: vi.fn(),
  postPlayback: vi.fn(),
  getPlaylist: vi.fn(),
  getTrackAccess: vi.fn(),
  sendDeviceCommand: vi.fn(() => Promise.resolve({ status: 'success' })),
}));

import { getPlayback, getPlaylist, getTrackAccess, postPlayback, sendDeviceCommand } from '../api/endpoints';

const song = (id: number): PlayableTrack => ({
  id,
  name: `Song ${id}`,
  artist: 'Band',
  type: 'song',
  duration: 200,
  icon_url: null,
  stream_url: `/track/${id}/stream/`,
});
const podcast = (id: number, position = 0): PlayableTrack => ({ ...song(id), type: 'podcast', duration: 3600, position });

/** An <audio> element whose events are queued until flush(), and dropped by load(). */
function fakeAudio() {
  const el = document.createElement('audio');
  let queued: string[] = [];
  let paused = true;
  let currentTime = 0;
  Object.defineProperty(el, 'paused', { get: () => paused });
  Object.defineProperty(el, 'readyState', { configurable: true, get: () => 4 });
  Object.defineProperty(el, 'currentTime', {
    get: () => currentTime,
    set: (v: number) => {
      currentTime = v;
    },
  });
  el.play = () => {
    if (paused) {
      paused = false;
      queued.push('play');
    }
    return Promise.resolve();
  };
  el.pause = () => {
    if (!paused) {
      paused = true;
      queued.push('pause');
    }
  };
  el.load = () => {
    queued = [];
    paused = true;
    currentTime = 0;
  };
  const flush = () => {
    const events = queued;
    queued = [];
    for (const type of events) el.dispatchEvent(new Event(type));
  };
  return { el, flush, setTime: (t: number) => (currentTime = t) };
}

type Internals = {
  persist(mode: 'state'): Promise<void>;
  heartbeat(): Promise<void>;
  poll(allowSameDevice: boolean): Promise<void>;
  tick(): void;
  lastPostMs: number;
  lastPollAt: number;
  lastActionAt: number;
  activeUntil: number;
};

const posts: PlaybackUpdate[] = [];
let serverOffset = 0;
let serverState: PlaybackState | null = null;
let answerPost: (body: PlaybackUpdate) => Promise<PlaybackUpdateResponse>;

const serverNow = () => Date.now() + serverOffset;

function remoteState(track: PlayableTrack, extra: Partial<PlaybackState> = {}): PlaybackState {
  return {
    track: { ...track, file_size: 0, download_url: null, position: track.position ?? 0, position_recorded_at_ms: track.position_recorded_at_ms ?? 0, last_played: null, updated_at: '2026-01-01T00:00:00Z', transcript_status: 'none', is_owner: true },
    position: 30,
    playlist: null,
    shuffle: false,
    is_playing: true,
    device_id: 'phone',
    device_name: 'Phone',
    recorded_at_ms: serverNow(),
    ...extra,
  };
}

let engine: PlayerEngine;
let audio: ReturnType<typeof fakeAudio>;
let detach: () => void;
let snap: EngineSnapshot;
// A user per test: IndexedDB (and the records restore() reads) persists across tests.
let nextUser = 1;

async function setup() {
  engine = new PlayerEngine();
  audio = fakeAudio();
  engine.subscribe(
    (s) => (snap = s),
    () => {},
  );
  detach = engine.attach(audio.el);
  engine.setUser(`engine-test-${nextUser++}`);
  await vi.waitFor(() => expect(getPlayback).toHaveBeenCalled());
  await settle();
}

/** Let pending promises (IndexedDB, mocked requests) run. */
const settle = () => new Promise((r) => setTimeout(r, 20));

/** Pretend the last user action was a while ago (poll results right after one are ignored). */
function ageActions() {
  const e = engine as unknown as Internals;
  e.lastActionAt -= 5000;
}

async function waitForPost(match: Partial<PlaybackUpdate>) {
  await vi.waitFor(() => expect(posts).toContainEqual(expect.objectContaining(match)), { timeout: POST_DEBOUNCE_MS * 6 });
  // Its answer too: a read is ignored while a report is in flight.
  await settle();
}

beforeEach(() => {
  posts.length = 0;
  serverOffset = 0;
  serverState = null;
  answerPost = async () => ({ status: 'success', applied_state: true, applied_podcast: true, state: null, server_time_ms: serverNow() });
  vi.mocked(getPlayback).mockImplementation(async () => ({ state: serverState, server_time_ms: serverNow() }) as PlaybackResponse);
  vi.mocked(postPlayback).mockImplementation(async (body) => {
    posts.push(body);
    return answerPost(body);
  });
  localStorage.clear();
});

afterEach(() => {
  detach?.();
  engine?.setUser(null);
  vi.clearAllMocks();
});

describe('quiet pauses whose event never fires', () => {
  it('says nothing about a broken track until the user wants to hear it', async () => {
    await setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    engine.loadPlaybackState(remoteState(song(1)), { autoplay: false });
    audio.el.dispatchEvent(new Event('error'));
    expect(snap.audioError).toBeNull();
    engine.play();
    audio.el.dispatchEvent(new Event('error'));
    expect(snap.audioError).not.toBeNull();
  });

  it('knows when a playlist has been played to its end', async () => {
    await setup();
    engine.playPlaylist({ id: 5, name: 'Book' }, [song(1), song(2)], 1);
    audio.flush();
    expect(snap.ended).toBe(false);
    audio.el.dispatchEvent(new Event('ended'));
    expect(snap.ended).toBe(true);
    engine.seek(3);
    expect(snap.ended).toBe(false);
  });

  it('takes on changes to the playlist it is playing', async () => {
    await setup();
    const book = { id: 5, name: 'Mix' };
    engine.playPlaylist(book, [song(1), song(2), song(3)], 1);
    engine.syncPlaylist(book, [song(3), song(2), { ...song(4), name: 'New' }]);
    expect(snap.queue.map((t) => t.id)).toEqual([3, 2, 4]);
    expect(snap.index).toBe(1);
    // The one playing is taken out: go on after the one before it.
    engine.syncPlaylist({ ...book, name: 'Renamed' }, [song(3), song(4)]);
    expect([snap.index, snap.playingQueued, snap.playlist?.name]).toEqual([0, true, 'Renamed']);
    engine.next();
    expect(snap.track?.id).toBe(4);
    engine.syncPlaylist(book, [song(3), { ...song(4), type: 'podcast' }]);
    expect(snap.track?.type).toBe('podcast');
  });

  it('goes on without a deleted track', async () => {
    await setup();
    const list = { id: 5, name: 'Mix' };
    engine.playPlaylist(list, [song(1), song(2), song(3)], 1);
    audio.flush();
    engine.enqueue(song(3), 'next');
    engine.forgetTrack(3);
    expect([snap.track?.id, snap.upNext.length, snap.queue.map((t) => t.id)]).toEqual([2, 0, [1, 2]]);
    engine.syncPlaylist(list, [song(1), song(2), song(4)]);
    posts.length = 0;
    engine.forgetTrack(2);
    expect([snap.track?.id, snap.index, snap.queue.map((t) => t.id)]).toEqual([4, 1, [1, 4]]);
    await waitForPost({ track_id: 4 });
    expect(posts.some((p) => p.track_id === 2)).toBe(false);
    // The last one: nothing is left to play.
    engine.forgetTrack(4);
    expect([snap.track, snap.playlist, snap.isPlaying, audio.el.getAttribute('src')]).toEqual([null, null, false, null]);
  });

  it('forgets what the user has lost access to, and goes on with the rest', async () => {
    await setup();
    // The tests' user ids aren't numbers.
    const user_id = `engine-test-${nextUser - 1}` as unknown as number;
    engine.playPlaylist({ id: 5, name: 'Mix' }, [song(1), song(2), song(3)]);
    audio.flush();
    engine.enqueue(song(4), 'last');
    vi.mocked(getTrackAccess).mockRejectedValueOnce(new TypeError('offline'));
    await engine.recheckAccess();
    expect(snap.queue).toHaveLength(3);

    vi.mocked(getTrackAccess).mockResolvedValueOnce({ user_id, track_ids: [4] });
    await engine.recheckAccess();
    expect(vi.mocked(getTrackAccess).mock.lastCall).toEqual([[1, 2, 3, 4]]);
    expect([snap.track?.id, snap.upNext, snap.queue]).toEqual([4, [], []]);

    vi.mocked(getTrackAccess).mockResolvedValueOnce({ user_id, track_ids: [] });
    await engine.recheckAccess();
    expect([snap.track, snap.playlist, snap.isPlaying]).toEqual([null, null, false]);
  });

  it('shows the new name of an edited track', async () => {
    await setup();
    engine.playPlaylist({ id: 5, name: 'Mix' }, [song(1), song(2)]);
    engine.syncTrack({ ...song(2), name: 'B' });
    engine.syncTrack({ ...song(1), name: 'A' });
    expect([snap.track?.name, ...snap.queue.map((t) => t.name)]).toEqual(['A', 'A', 'B']);
  });

  it('pauses when another tab starts', async () => {
    await setup();
    engine.playTrack(song(1));
    audio.flush();
    const tab = new BroadcastChannel('ll-player');
    tab.postMessage({ playing: 'someone else' });
    await settle();
    expect(snap.isPlaying).toBe(true);
    tab.postMessage({ playing: `engine-test-${nextUser - 1}` });
    await vi.waitFor(() => expect(snap.isPlaying).toBe(false));
    tab.close();
  });

  it('reports a user pause after switching tracks while playing', async () => {
    await setup();
    engine.playTrack(song(1));
    audio.flush();
    expect(snap.isPlaying).toBe(true);

    // Switching while playing pauses quietly; load() drops that 'pause' event.
    engine.playTrack(song(2));
    audio.flush();
    expect(snap.isPlaying).toBe(true);
    await waitForPost({ track_id: 2, is_playing: true });

    posts.length = 0;
    engine.pause();
    audio.flush();
    expect(snap.isPlaying).toBe(false);
    await waitForPost({ track_id: 2, is_playing: false });
  });

  it('shows paused after yielding to another device playing a different track', async () => {
    await setup();
    engine.playTrack(song(1));
    audio.flush();
    await waitForPost({ track_id: 1, is_playing: true });
    ageActions();

    serverState = remoteState(song(2), { recorded_at_ms: serverNow() + 1000 });
    await (engine as unknown as Internals).heartbeat();
    audio.flush();

    expect(snap.track?.id).toBe(2);
    expect(snap.isPlaying).toBe(false);
    expect(snap.remoteDevice).toMatchObject({ deviceId: 'phone', isPlaying: true });
    expect(audio.el.paused).toBe(true);
  });

  it('keeps a book that was opened to read while another device plays', async () => {
    const book = { id: 9, name: 'Rain' };
    const chapter = (id: number, position = 0): PlayableTrack => ({ ...podcast(id, position), type: 'audiobook' });
    await setup();
    const internals = engine as unknown as Internals;
    const phone = (extra: Partial<PlaybackState> = {}) => remoteState(podcast(1), { position: 2000, recorded_at_ms: serverNow() + 1000, ...extra });
    const poll = async (state: PlaybackState) => {
      serverState = state;
      internals.lastActionAt = 0;
      await internals.poll(false);
    };
    await poll(phone());
    expect(snap.remoteDevice?.isPlaying).toBe(true);

    engine.playPlaylist(book, [chapter(7, 500), chapter(8)], 0, { autoplay: false });
    audio.flush();
    // The server doesn't take this while the phone plays.
    answerPost = async () => ({ status: 'success', applied_state: false, state: phone(), server_time_ms: serverNow() }) as never;
    await waitForPost({ track_id: 7, position: 500, is_playing: false });
    expect([snap.track?.id, snap.isPlaying, snap.remoteDevice]).toEqual([7, false, null]);
    await poll(phone({ recorded_at_ms: serverNow() + 6000 }));
    await poll(phone({ recorded_at_ms: serverNow() + 7000, is_playing: false }));
    internals.tick();
    expect([snap.track?.id, snap.playlist]).toEqual([7, book]);

    // Heard further on the phone: from there.
    await poll(remoteState(chapter(8), { playlist: book, position: 40, is_playing: false, recorded_at_ms: serverNow() + 8000 }));
    expect(snap.track?.id).toBe(8);
    // The player was closed.
    engine.followDevices();
    await poll(phone({ recorded_at_ms: serverNow() + 9000 }));
    expect(snap.track?.id).toBe(1);
  });

  it('clears the playing state on logout', async () => {
    await setup();
    engine.playTrack(song(1));
    audio.flush();
    engine.setUser(null);
    audio.flush();
    expect(snap.isPlaying).toBe(false);
    expect(snap.track).toBeNull();
  });
});

describe('clock offset', () => {
  it('sends recorded_at on the server clock', async () => {
    serverOffset = 120_000; // this device is two minutes slow
    await setup();
    engine.playTrack(song(1));
    audio.flush();
    await waitForPost({ track_id: 1 });
    const sent = posts.at(-1)!.recorded_at!;
    expect(Math.abs(sent - serverNow())).toBeLessThan(1_000);
  });
});

describe('heartbeat', () => {
  it('reports the state as of its read, with the recorded_at it saw', async () => {
    await setup();
    engine.playTrack(song(1));
    audio.flush();
    await waitForPost({ track_id: 1, is_playing: true });
    ageActions();
    serverState = remoteState(song(1), { device_id: engine.deviceId, recorded_at_ms: serverNow() - 10 });

    posts.length = 0;
    let readAt = 0;
    vi.mocked(getPlayback).mockImplementationOnce(async () => {
      readAt = serverNow();
      await new Promise((r) => setTimeout(r, 50));
      return { state: serverState, server_time_ms: serverNow() } as PlaybackResponse;
    });
    await (engine as unknown as Internals).heartbeat();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ is_playing: true, seen_recorded_at_ms: serverState!.recorded_at_ms });
    expect(posts[0].recorded_at!).toBeLessThanOrEqual(readAt + 5);
  });

  it('hands over at once when the server rejects the heartbeat for a newer takeover', async () => {
    await setup();
    engine.playTrack(song(1));
    audio.flush();
    await waitForPost({ track_id: 1, is_playing: true });
    ageActions();

    // The read still shows our state; the takeover lands before our report.
    serverState = remoteState(song(1), { device_id: engine.deviceId, recorded_at_ms: serverNow() - 10 });
    const takeover = remoteState(song(2), { recorded_at_ms: serverNow() + 500 });
    answerPost = async () => ({
      status: 'success',
      applied_state: false,
      applied_podcast: false,
      state: takeover,
      server_time_ms: serverNow(),
    });
    await (engine as unknown as Internals).heartbeat();
    audio.flush();
    expect(audio.el.paused).toBe(true);
    expect(snap.isPlaying).toBe(false);
    expect(snap.track?.id).toBe(2);
  });
});

describe('podcast overrides', () => {
  it('stop hiding progress made on another device since', async () => {
    await setup();
    engine.playTrack(podcast(7));
    audio.flush();
    await settle(); // the start position is applied once play() settles
    audio.setTime(600);
    engine.pause();
    audio.flush();
    await waitForPost({ track_id: 7, is_playing: false, position: 600 });
    await settle();

    // Pages rendered before this device played on still show 0: the override wins.
    expect(engine.getPodcastPosition(7, 0)).toBe(600);
    engine.playTrack(song(1));
    audio.flush();
    engine.pause();
    audio.flush();
    await settle();
    ageActions();
    (engine as unknown as Internals).activeUntil = 0;

    // Later another device reports (it played the podcast on, then moved to another track).
    serverState = remoteState(song(3), { is_playing: false, recorded_at_ms: serverNow() + 1000 });
    await (engine as unknown as Internals).poll(false);
    // A freshly fetched page with the phone's progress is no longer overridden...
    expect(engine.getPodcastPosition(7, 2400)).toBe(2400);
    // ...and a page older than the override still doesn't roll it back.
    expect(engine.getPodcastPosition(7, 0)).toBe(600);
    // With the server's recorded_at, newest wins outright.
    expect(engine.getPodcastPosition(7, 300, serverNow() + 2000)).toBe(300);
  });

  it('report the shown estimate, not the idle element, while another device plays', async () => {
    await setup();
    serverState = remoteState(podcast(7), { position: 1200, recorded_at_ms: serverNow() });
    await (engine as unknown as Internals).poll(false);
    expect(snap.remoteDevice?.isPlaying).toBe(true);
    // The idle element sits at the first adoption; another device plays on.
    audio.setTime(5);
    serverState = remoteState(podcast(7), { position: 1500, recorded_at_ms: serverNow() + 1 });
    await (engine as unknown as Internals).poll(false);

    posts.length = 0;
    (engine as unknown as Internals).activeUntil = Date.now() + 1000;
    await (engine as unknown as Internals).persist('state');
    await waitForPost({ track_id: 7 });
    expect(posts.at(-1)!.position).toBeGreaterThanOrEqual(1500);
  });
});

describe('other devices', () => {
  /** Another device is playing song 7. */
  async function watchPhone(extra: Partial<PlaybackState> = {}) {
    await setup();
    serverState = remoteState(song(7), { recorded_at_ms: serverNow(), ...extra });
    await (engine as unknown as Internals).poll(false);
    vi.mocked(sendDeviceCommand).mockClear();
    posts.length = 0;
  }
  const sent = () => vi.mocked(sendDeviceCommand).mock.calls;

  it('sends the controls to the device that plays, without playing here', async () => {
    await watchPhone();
    engine.togglePlay();
    expect(sent()).toEqual([['phone', { action: 'pause' }]]);
    expect(snap.remoteDevice?.isPlaying).toBe(false);
    expect(audio.el.paused).toBe(true);

    engine.setDevices([{ device_id: 'phone', name: 'Phone' }]);
    engine.togglePlay();
    engine.next();
    expect(sent().slice(1).map(([, order]) => order.action)).toEqual(['play', 'next']);
  });

  it('plays a picked track there', async () => {
    await watchPhone();
    engine.playTrack(song(9));
    audio.flush();
    expect(sent()).toEqual([['phone', expect.objectContaining({ action: 'load', track_id: 9, play: true })]]);
    expect(audio.el.paused).toBe(true);
    expect(snap.track?.id).toBe(9);
  });

  it('plays here when the paused device is gone', async () => {
    await watchPhone({ is_playing: false });
    engine.play();
    audio.flush();
    expect(sent()).toEqual([]);
    expect(snap.isPlaying).toBe(true);
    expect(snap.remoteDevice).toBeNull();
  });

  it('plays here rather than on a paused device it did not pause', async () => {
    await watchPhone({ is_playing: false });
    engine.setDevices([{ device_id: 'phone', name: 'Phone' }]);
    engine.togglePlay();
    audio.flush();
    expect(sent()).toEqual([]);
    expect(snap.isPlaying).toBe(true);
  });

  it('plays here when the device to resume is not there after all', async () => {
    await watchPhone();
    engine.setDevices([{ device_id: 'phone', name: 'Phone' }]);
    engine.togglePlay();
    vi.mocked(sendDeviceCommand).mockRejectedValueOnce(new ApiError(404, 'gone'));
    engine.togglePlay();
    await settle();
    audio.flush();
    expect(snap.isPlaying).toBe(true);
    expect(snap.remoteDevice).toBeNull();
  });

  it('takes over, paused, when the device that plays drops off', async () => {
    await watchPhone();
    engine.setDevices([{ device_id: 'phone', name: 'Phone' }]);
    engine.setDevices([]);
    expect(snap.remoteDevice).toBeNull();
    expect(snap.isPlaying).toBe(false);
    await (engine as unknown as Internals).poll(false);
    expect(snap.remoteDevice).toBeNull();
    expect(posts).toEqual([]);
    engine.togglePlay();
    audio.flush();
    expect(sent()).toEqual([]);
    expect(snap.isPlaying).toBe(true);
  });

  it('is not taken back by what a dropped device reported before it left', async () => {
    await watchPhone();
    engine.setDevices([{ device_id: 'phone', name: 'Phone' }]);
    // Its last report, which this one hasn't read yet.
    serverState = remoteState(song(7), { recorded_at_ms: serverNow() + 1 });
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10);
    engine.setDevices([]);
    await (engine as unknown as Internals).poll(false);
    expect(snap.remoteDevice).toBeNull();
    // One it sends afterwards shows that it is still there.
    later.mockReturnValue(Date.now() + 2000);
    serverState = remoteState(song(7), { recorded_at_ms: serverNow() });
    await (engine as unknown as Internals).poll(false);
    expect(snap.remoteDevice?.deviceId).toBe('phone');
    later.mockRestore();
  });

  it('moves playback here when this device is picked', async () => {
    await watchPhone();
    engine.transferTo(engine.deviceId);
    audio.flush();
    expect(snap.isPlaying).toBe(true);
    await waitForPost({ track_id: 7, is_playing: true });
  });

  it('hands over to another device and goes on here until that one plays', async () => {
    await setup();
    engine.playTrack(song(1));
    audio.flush();
    await settle();
    audio.setTime(50);
    engine.setDevices([{ device_id: 'phone', name: 'Phone' }]);
    vi.mocked(sendDeviceCommand).mockClear();
    engine.transferTo('phone');
    expect(sent()).toEqual([['phone', expect.objectContaining({ action: 'load', track_id: 1, value: 50, play: true })]]);
    expect(snap.isPlaying).toBe(true);
  });

  it('does what another device says, itself', async () => {
    await watchPhone();
    engine.obey({ id: 1, action: 'load', value: 12, track: remoteState(song(3)).track!, play: true });
    audio.flush();
    expect(sent()).toEqual([]);
    expect(snap.track?.id).toBe(3);
    expect(snap.isPlaying).toBe(true);
    engine.obey({ id: 2, action: 'pause', value: null });
    audio.flush();
    expect(snap.isPlaying).toBe(false);
  });
});

describe('replay after failures', () => {
  it('replays what failed once a request succeeds again', async () => {
    await setup();
    engine.playTrack(podcast(7));
    audio.flush();
    await settle(); // the start position is applied once play() settles
    audio.setTime(900);
    answerPost = async () => {
      throw new TypeError('Failed to fetch');
    };
    engine.pause();
    audio.flush();
    await waitForPost({ track_id: 7, is_playing: false });
    await settle();

    // The server is back; navigator.onLine never changed, so no 'online' event.
    answerPost = async () => ({ status: 'success', applied_state: true, applied_podcast: true, state: null, server_time_ms: serverNow() });
    posts.length = 0;
    await (engine as unknown as Internals).poll(false);
    await waitForPost({ track_id: 7, position: 900, podcast_only: true });
  });
});

describe('expired session', () => {
  it('keeps playing, warns once and stops background sync on a 401', async () => {
    await setup();
    const toast = vi.fn();
    engine.setToast(toast);
    engine.playTrack(song(1));
    audio.flush();
    await waitForPost({ track_id: 1, is_playing: true });
    ageActions();

    const expired = () => Promise.reject(new ApiError(401, 'Authentication required.'));
    vi.mocked(getPlayback).mockImplementation(expired);
    answerPost = expired;
    const e = engine as unknown as Internals;
    await e.heartbeat();
    await settle();
    await e.heartbeat();
    await settle();

    expect(snap.isPlaying).toBe(true);
    expect(audio.el.paused).toBe(false);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('session has expired'), 'warning');

    // The 1 s tick no longer heartbeats or polls.
    vi.mocked(getPlayback).mockClear();
    posts.length = 0;
    e.lastPostMs = e.lastPollAt = 0;
    e.tick();
    await settle();
    expect(getPlayback).not.toHaveBeenCalled();
    expect(posts.filter((p) => !p.podcast_only)).toEqual([]);

    // Logged in again (e.g. in another tab): the next request that works
    // resumes background sync.
    vi.mocked(getPlayback).mockImplementation(async () => ({ state: serverState, server_time_ms: serverNow() }) as PlaybackResponse);
    await e.poll(false);
    e.lastPostMs = e.lastPollAt = 0;
    e.tick();
    await vi.waitFor(() => expect(getPlayback).toHaveBeenCalledTimes(2));
  });
});

describe('snapshots', () => {
  it('are not re-emitted when a poll adopts the same state again', async () => {
    await setup();
    serverState = remoteState(song(2), { is_playing: false });
    await (engine as unknown as Internals).poll(false);
    const before = snap;
    // A newer report that changes nothing we show.
    serverState = { ...serverState, recorded_at_ms: serverState.recorded_at_ms + 1 };
    await (engine as unknown as Internals).poll(false);
    expect(snap).toBe(before);
  });
});

describe('queue, repeat and sleep at the end', () => {
  const mix = { id: 5, name: 'Mix' };
  const end = async () => {
    // Let the start position be applied first.
    await settle();
    audio.setTime(200);
    // A real element pauses itself at the end.
    (audio.el as HTMLAudioElement).pause();
    audio.flush();
    audio.el.dispatchEvent(new Event('ended'));
    audio.flush();
  };

  it('plays hand-queued tracks before going on with the playlist', async () => {
    await setup();
    engine.playPlaylist(mix, [song(1), song(2)]);
    engine.enqueue(song(8), 'last');
    engine.enqueue(song(9), 'next');
    expect(snap.upNext.map((t) => t.id)).toEqual([9, 8]);
    engine.next();
    expect(snap.track?.id).toBe(9);
    engine.next();
    expect(snap.track?.id).toBe(8);
    expect(snap.upNext).toEqual([]);
    expect(snap.playlist?.id).toBe(5);
    engine.next();
    expect(snap.track?.id).toBe(2);
  });

  it('jumps within both lists, dropping the queued tracks skipped over', async () => {
    await setup();
    engine.playPlaylist(mix, [song(1), song(2), song(3)]);
    [7, 8, 9].forEach((id) => engine.enqueue(song(id), 'last'));
    engine.removeFromUpNext(0);
    engine.jumpTo(1, 'upNext');
    expect(snap.track?.id).toBe(9);
    expect(snap.upNext).toEqual([]);
    engine.jumpTo(2);
    expect(snap.track?.id).toBe(3);
  });

  it('goes back to a one-song playlist on repeat after a track queued by hand', async () => {
    await setup();
    engine.playPlaylist(mix, [song(1)]);
    engine.cycleRepeat();
    engine.enqueue(song(9), 'next');
    engine.next();
    audio.flush();
    await end();
    expect([snap.track?.id, snap.playingQueued]).toEqual([1, false]);
  });

  it('repeats a song, or the whole playlist', async () => {
    await setup();
    engine.playPlaylist(mix, [song(1), song(2)], 1);
    audio.flush();
    engine.cycleRepeat();
    expect(snap.repeat).toBe('all');
    await end();
    expect(snap.track?.id).toBe(1);
    engine.cycleRepeat();
    expect(snap.repeat).toBe('one');
    await end();
    expect(snap.track?.id).toBe(1);
    expect(audio.el.currentTime).toBe(0);
    expect(audio.el.paused).toBe(false);
  });

  it('stops at the end of the track when asked, with the next one ready', async () => {
    await setup();
    engine.playPlaylist(mix, [song(1), song(2)]);
    audio.flush();
    engine.setStopAtEnd(true);
    await end();
    expect(snap.track?.id).toBe(2);
    expect(audio.el.paused).toBe(true);
    expect(snap.stopAtEnd).toBe(false);
  });

  it('goes back to the start of a song a few seconds in, then to the previous one', async () => {
    await setup();
    engine.playPlaylist(mix, [song(1), song(2)], 1);
    audio.flush();
    await settle();
    audio.setTime(60);
    audio.el.dispatchEvent(new Event('timeupdate'));
    engine.prev();
    expect(snap.track?.id).toBe(2);
    expect(audio.el.currentTime).toBe(0);
    engine.prev();
    expect(snap.track?.id).toBe(1);
  });
});

describe('spoken audio', () => {
  it('remembers one speed for music and one for spoken audio', async () => {
    await setup();
    engine.playTrack(podcast(7));
    engine.setPlaybackRate(1.5);
    engine.playTrack(song(1));
    expect(snap.playbackRate).toBe(1);
    engine.playTrack({ ...podcast(8), type: 'audiobook' });
    expect(snap.playbackRate).toBe(1.5);
    expect(audio.el.playbackRate).toBe(1.5);
  });

  it('saves a finished episode at its end', async () => {
    await setup();
    engine.playTrack(podcast(7));
    audio.flush();
    await settle();
    audio.setTime(3599);
    audio.el.dispatchEvent(new Event('ended'));
    await waitForPost({ track_id: 7, position: 3600 });
    expect(engine.getPodcastPosition(7, 0)).toBe(3600);
  });

  it('marks an episode as played, and as not played, without touching playback', async () => {
    await setup();
    engine.playTrack(song(1));
    engine.markPlayed(podcast(7), true);
    expect(engine.getPodcastPosition(7, 100)).toBe(3600);
    await waitForPost({ track_id: 7, position: 3600, podcast_only: true, mark_only: true });
    engine.markPlayed(podcast(7), false);
    expect(engine.getPodcastPosition(7, 100)).toBe(0);
    expect(snap.track?.id).toBe(1);
  });
});

describe('podcasts and books', () => {
  const show = { id: 6, name: 'Show' };
  const ids = () => snap.queue.map((t) => t.id);
  const episodes = [1, 2, 3, 4, 5, 6, 7, 8].map((id) => podcast(id));

  it('play in order whatever shuffle was set to', async () => {
    await setup();
    engine.playPlaylist({ id: 5, name: 'Mix' }, [song(11), song(12)]);
    engine.toggleShuffle();
    engine.playPlaylist(show, episodes);
    expect([snap.shuffle, ids()]).toEqual([false, episodes.map((t) => t.id)]);
    // Also while a song queued by hand, whose controls have shuffle, plays.
    engine.enqueue(song(11), 'next');
    engine.next();
    engine.toggleShuffle();
    expect([snap.track?.id, snap.shuffle]).toEqual([11, false]);
    engine.next();
    expect(snap.track?.id).toBe(2);
  });

  it('go on where they were after a reload during a track queued by hand', async () => {
    const played = episodes.map((t, i) => ({ ...t, last_played: i === 3 ? '2026-01-02T00:00:00Z' : i === 0 ? '2026-01-01T00:00:00Z' : null }));
    vi.mocked(getPlaylist).mockResolvedValue({ ...show, items: played } as never);
    serverState = remoteState(song(11), { playlist: show, device_id: null as never, is_playing: false });
    await setup();
    await vi.waitFor(() => expect(snap.queue).toHaveLength(8));
    expect([snap.track?.id, snap.index, snap.playingQueued]).toEqual([11, 3, true]);
    // The same state again (a poll) changes nothing.
    engine.loadPlaybackState(serverState!, { autoplay: false });
    expect([snap.index, snap.playingQueued]).toEqual([3, true]);
    engine.next();
    expect(snap.track?.id).toBe(5);
  });
});

describe('claimStart', () => {
  it('is over once something else was started or asked for', async () => {
    await setup();
    const first = engine.claimStart();
    expect(first()).toBe(true);
    const second = engine.claimStart();
    expect([first(), second()]).toEqual([false, true]);
    engine.playTrack(song(1));
    expect(second()).toBe(false);
  });
});

describe('picking up again after a reload', () => {
  const mix = { id: 5, name: 'Mix' };
  const songs = Array.from({ length: 20 }, (_, i) => song(i + 1));
  const own = (track: PlayableTrack, extra: Partial<PlaybackState> = {}) =>
    remoteState(track, { playlist: mix, device_id: null as never, is_playing: false, ...extra });

  it('has the whole playlist still to come when shuffled', async () => {
    vi.mocked(getPlaylist).mockResolvedValue({ ...mix, items: songs } as never);
    serverState = own(song(7), { shuffle: true });
    await setup();
    await vi.waitFor(() => expect(snap.queue).toHaveLength(20));
    expect([snap.index, snap.queue[0].id]).toEqual([0, 7]);
  });

  it('keeps the playlist when it cannot be loaded, and asks again', async () => {
    vi.mocked(getPlaylist).mockRejectedValueOnce(new TypeError('offline'));
    serverState = own(song(7));
    await setup();
    expect([snap.playlist?.id, snap.queue.length]).toEqual([5, 0]);
    vi.mocked(getPlaylist).mockResolvedValue({ ...mix, items: songs } as never);
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(snap.index).toBe(6));
  });

  it('forgets a playlist that is gone', async () => {
    vi.mocked(getPlaylist).mockRejectedValue(new ApiError(404, 'Not found.'));
    serverState = own(song(7));
    await setup();
    expect([snap.track?.id, snap.playlist]).toEqual([7, null]);
  });

  it('goes on after the right track when one of the playlist was played out of turn', async () => {
    vi.mocked(getPlaylist).mockResolvedValue({ ...mix, items: songs } as never);
    await setup();
    engine.playPlaylist(mix, songs, 1);
    engine.enqueue(song(15), 'next');
    engine.next();
    audio.flush();
    await waitForPost({ track_id: 15, is_playing: true });
    const user = `engine-test-${nextUser - 1}`;
    detach();
    engine = new PlayerEngine();
    audio = fakeAudio();
    engine.subscribe((s) => (snap = s), () => {});
    detach = engine.attach(audio.el);
    engine.setUser(user);
    await vi.waitFor(() => expect(snap.queue).toHaveLength(20));
    expect([snap.track?.id, snap.playingQueued]).toEqual([15, true]);
    engine.next();
    expect(snap.track?.id).toBe(3);
  });
});

describe('a shared session', () => {
  const mix = { id: 5, name: 'Mix' };

  it('counts as paused while its own sound is stuck', async () => {
    await setup();
    engine.playPlaylist(mix, [song(1), song(2)]);
    audio.flush();
    await settle();
    expect(engine.sharedState()).toMatchObject({ track_id: 1, next_track_id: 2, playlist_id: mix.id, is_playing: true });
    let readyState = 2;
    Object.defineProperty(audio.el, 'readyState', { configurable: true, get: () => readyState });
    audio.el.dispatchEvent(new Event('waiting'));
    expect(engine.sharedState().is_playing).toBe(true);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 3000);
    expect(engine.sharedState().is_playing).toBe(false);
    readyState = 4;
    audio.el.dispatchEvent(new Event('playing'));
    expect(engine.sharedState().is_playing).toBe(true);
    clock.mockRestore();
    Object.defineProperty(audio.el, 'error', { configurable: true, get: () => ({ code: 2 }) });
    expect(engine.sharedState().is_playing).toBe(false);
  });

  it('does not call it paused between two tracks', async () => {
    await setup();
    engine.playPlaylist(mix, [song(1), song(2)]);
    audio.flush();
    await settle();
    // As browsers do at the end, before the 'ended' event.
    Object.defineProperty(audio.el, 'ended', { configurable: true, get: () => true });
    audio.el.pause();
    audio.flush();
    expect(audio.el.paused).toBe(true);
    expect(engine.sharedState()).toMatchObject({ track_id: 1, is_playing: true });
    engine.setStopAtEnd(true);
    expect(engine.sharedState().is_playing).toBe(false);
    engine.setStopAtEnd(false);
    engine.playTrack(song(3));
    expect(engine.sharedState().is_playing).toBe(false);
  });

  it('tells what comes next, as the queue lists it', async () => {
    await setup();
    const songs = Array.from({ length: 150 }, (_, i) => song(i + 1));
    engine.playPlaylist(mix, songs, 1);
    audio.flush();
    await settle();
    engine.enqueue(song(200), 'last');
    const state = engine.sharedState();
    expect([state.up_next_ids, state.next_track_id]).toEqual([[200], 200]);
    expect(state.rest_ids).toEqual(songs.slice(2, 102).map((t) => t.id));
  });

  it('keeps its own player silent while a friend has the sound', async () => {
    await setup();
    engine.playPlaylist(mix, [song(1), song(2)]);
    audio.flush();
    await settle();
    // A playlist that is still being fetched.
    const isLatest = engine.claimStart();
    const onSleep = vi.fn();
    engine.suspend(onSleep);
    audio.flush();
    expect([audio.el.paused, snap.isPlaying, isLatest()]).toEqual([true, false, false]);
    engine.play();
    engine.playTrack(song(3));
    expect(audio.el.paused).toBe(true);
    expect(engine.sleep()).toBe(false);
    expect(onSleep).toHaveBeenCalledOnce();
    engine.resume();
    engine.play();
    expect(audio.el.paused).toBe(false);
  });
});

describe('changes while playing', () => {
  const mix = { id: 5, name: 'Mix' };

  it('lets shuffle be turned off in a mixed playlist that starts with an episode', async () => {
    await setup();
    engine.playPlaylist(mix, [podcast(1), song(2), song(3)], 1, { shuffle: true });
    engine.toggleShuffle();
    expect([snap.shuffle, snap.queue.map((t) => t.id)]).toEqual([false, [1, 2, 3]]);
  });

  it('follows another window of this browser once this one is used again', async () => {
    await setup();
    engine.playTrack(podcast(1));
    audio.flush();
    engine.pause();
    audio.flush();
    await waitForPost({ track_id: 1, is_playing: false });
    ageActions();
    serverState = remoteState(podcast(1), { device_id: engine.deviceId, position: 3000, recorded_at_ms: serverNow() + 60_000 });
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(audio.el.currentTime).toBe(3000));
    expect(snap.remoteDevice).toBeNull();
  });

  it('loads a bookmark afresh after its track failed', async () => {
    await setup();
    engine.playTrack(song(1));
    const load = vi.spyOn(audio.el, 'load');
    Object.defineProperty(audio.el, 'error', { configurable: true, get: () => ({ code: 2 }) });
    engine.loadPlaybackState(remoteState(song(1), { position: 20 }));
    expect(load).toHaveBeenCalled();
  });

  it('plays the new audio of a track that got another recording', async () => {
    await setup();
    engine.playPlaylist(mix, [song(1), song(2)]);
    audio.flush();
    await settle();
    const load = vi.spyOn(audio.el, 'load');
    engine.syncTrack({ ...song(2), duration: 500 });
    expect(snap.queue[1].duration).toBe(500);
    expect(load).not.toHaveBeenCalled();
    engine.syncTrack({ ...song(1), duration: 500 });
    expect(load).toHaveBeenCalled();
    expect([snap.track?.duration, audio.el.paused]).toEqual([500, false]);
  });

  it('takes up a track added to the playlist elsewhere', async () => {
    await setup();
    engine.playPlaylist(mix, [song(1)]);
    vi.mocked(getPlaylist).mockResolvedValue({ ...mix, items: [song(1), song(2)] } as never);
    await engine.refreshPlaylist(8);
    expect(snap.queue).toHaveLength(1);
    await engine.refreshPlaylist(5);
    expect(snap.queue.map((t) => t.id)).toEqual([1, 2]);
  });
});
