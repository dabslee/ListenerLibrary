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
}));

import { getPlayback, postPlayback } from '../api/endpoints';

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
  Object.defineProperty(el, 'readyState', { get: () => 4 });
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
    engine.toggleShuffle();
    await waitForPost({ track_id: 7 });
    expect(posts.at(-1)!.position).toBeGreaterThanOrEqual(1500);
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
