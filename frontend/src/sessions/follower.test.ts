// The guest's player against an <audio> stub with a clock of its own.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type { JoinedSession, Person, Track } from '../api/types';
import { POLL_MS, SessionFollower, type Ending, type FollowerSnapshot } from './follower';

vi.mock('../api/endpoints', () => ({ getSharedSession: vi.fn(), joinSharedSession: vi.fn(), leaveSharedSession: vi.fn(), sendSessionCommand: vi.fn() }));
import { getSharedSession, joinSharedSession, leaveSharedSession, sendSessionCommand } from '../api/endpoints';

/** The server's clock is an hour ahead. */
const OFFSET = 3_600_000;
const serverNow = () => Date.now() + OFFSET;

const ann: Person = { id: 2, username: 'ann', avatar_url: null, avatar_color: '#000' };
const track = (id: number) => ({ id, name: `Song ${id}`, type: 'song', duration: 200, stream_url: `/track/${id}/stream/` }) as Track & { can_open: boolean };

let state: JoinedSession;
const host = (patch: Partial<JoinedSession>) => (state = { ...state, recorded_at_ms: serverNow(), ...patch });
const answer = async () => ({ session: { ...state, server_time_ms: serverNow() } });

/** Plays with the (fake) time that passes. `src` loads at once, unless it is told not to. */
function fakeAudio() {
  const el = document.createElement('audio');
  let paused = true;
  let base = 0;
  let since = 0;
  let rate = 1;
  let isLoaded = false;
  let hasFailed = false;
  const fake = { el, jumps: [] as number[], rates: [] as number[], refuse: false, isBroken: false, loaded: 200, seekCost: 0, now: () => (paused ? base : base + (Math.max(0, Date.now() - since) / 1000) * rate), stop: () => clearInterval(timer) };
  const rebase = () => {
    base = fake.now();
    since = Date.now();
  };
  const define = (name: string, get: () => unknown, set?: (v: never) => void) => Object.defineProperty(el, name, { configurable: true, get, set });
  define('paused', () => paused);
  define('duration', () => (isLoaded ? 200 : NaN));
  define('readyState', () => (!isLoaded ? 0 : !paused && Date.now() < since ? 1 : 4));
  define('buffered', () => ({ length: 1, start: () => 0, end: () => fake.loaded + 1 }));
  define('ended', () => isLoaded && fake.now() >= 200);
  define('error', () => (hasFailed ? { code: 4 } : null));
  define('currentTime', () => Math.min(200, fake.now()), (v: number) => {
    base = v;
    // It stands still until that is loaded.
    since = Date.now() + (v > fake.loaded ? fake.seekCost * 1000 : 0);
    fake.jumps.push(v);
  });
  define('playbackRate', () => rate, (v: number) => {
    rebase();
    rate = v;
    fake.rates.push(v);
  });
  const timer = setInterval(() => !paused && isLoaded && el.dispatchEvent(new Event('timeupdate')), 250);
  let loads = 0;
  el.load = () => {
    loads++;
    paused = true;
    base = 0;
    isLoaded = hasFailed = false;
    if (el.getAttribute('src')) {
      queueMicrotask(() => {
        hasFailed = fake.isBroken;
        isLoaded = !hasFailed;
        el.dispatchEvent(new Event(hasFailed ? 'error' : 'loadedmetadata'));
      });
    }
  };
  el.play = () => {
    if (fake.refuse) return Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    if (paused) {
      since = Date.now();
      paused = false;
      el.dispatchEvent(new Event('play'));
    }
    return Promise.resolve();
  };
  el.pause = () => {
    if (paused) return;
    rebase();
    paused = true;
    // Queued, and dropped by a load() meanwhile, as in browsers.
    const load = loads;
    queueMicrotask(() => load === loads && el.dispatchEvent(new Event('pause')));
  };
  return fake;
}

let audio: ReturnType<typeof fakeAudio>;
let follower: SessionFollower;
let snap: FollowerSnapshot;
let endings: Ending[];

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** How far off this player is. */
const off = () => audio.now() - (state.position + (state.is_playing ? (serverNow() - state.recorded_at_ms) / 1000 : 0));

async function join() {
  await follower.join(7, '1');
  await pass(0);
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_700_000_000_000 });
  vi.stubGlobal('BroadcastChannel', undefined);
  state = {
    id: 7, host: ann, can_control: false, listeners: [], track: track(1), next_track: track(2), playlist: null, book: null, queue_key: 'a',
    position: 50, is_playing: true, playback_rate: 1, recorded_at_ms: serverNow() - 4000, server_time_ms: 0,
  };
  vi.mocked(joinSharedSession).mockImplementation(answer);
  vi.mocked(getSharedSession).mockImplementation(answer);
  vi.mocked(leaveSharedSession).mockResolvedValue({ status: 'success' });
  vi.mocked(sendSessionCommand).mockResolvedValue({ status: 'success' });
  audio = fakeAudio();
  endings = [];
  follower = new SessionFollower(audio.el, (s) => (snap = s), () => {}, (_, why) => endings.push(why));
});

afterEach(() => {
  follower.leave();
  audio.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('SessionFollower', () => {
  it('starts where the host is by now, and stays there', async () => {
    await join();
    expect(audio.el.getAttribute('src')).toBe('/track/1/stream/');
    expect(audio.now()).toBeCloseTo(54);
    expect(snap).toMatchObject({ isPlaying: true, blocked: false, failed: false, track: { id: 1 } });
    await pass(5 * POLL_MS);
    expect(audio.jumps).toHaveLength(1);
    expect(off()).toBeCloseTo(0);
  });

  it('pauses, goes on and moves with the host', async () => {
    await join();
    host({ is_playing: false, position: 56 });
    await pass(POLL_MS);
    expect(audio.el.paused).toBe(true);
    expect(audio.now()).toBeCloseTo(56);
    host({ is_playing: true });
    await pass(POLL_MS);
    expect(audio.el.paused).toBe(false);
    expect(Math.abs(off())).toBeLessThan(0.4);
    host({ position: 120 });
    await pass(POLL_MS);
    expect(off()).toBeCloseTo(0);
    host({ playback_rate: 1.5 });
    await pass(POLL_MS);
    expect(audio.el.playbackRate).toBeGreaterThan(1.4);
  });

  it('does what a guest who may control presses at once, and tells the host', async () => {
    state.can_control = true;
    await join();
    await follower.toggle();
    expect(sendSessionCommand).toHaveBeenLastCalledWith(7, { action: 'pause', value: null, track_id: 1 });
    expect(audio.el.paused).toBe(true);
    expect(snap.session!.is_playing).toBe(false);
    // The host's player hasn't done it yet when this report comes.
    host({ position: 56 });
    await pass(POLL_MS);
    expect(audio.el.paused).toBe(true);
    host({ is_playing: false, position: 54.5 });
    await pass(POLL_MS);
    expect(audio.now()).toBeCloseTo(54.5);

    await follower.toggle();
    expect(audio.el.paused).toBe(false);
    host({ is_playing: true });
    await pass(POLL_MS);
    await follower.control('skip', 30);
    await follower.control('skip', 30);
    expect(audio.now()).toBeGreaterThan(114);
    // Only the first of the two.
    host({ position: 87 });
    await pass(POLL_MS);
    expect(audio.now()).toBeGreaterThan(114);
    host({ position: audio.now() });
    await pass(POLL_MS);
    await follower.control('rate', 2);
    expect(audio.el.playbackRate).toBe(2);
  });

  it('goes back to what the host does when that did not do what was pressed', async () => {
    state.can_control = true;
    await join();
    await follower.control('pause');
    for (let i = 0; i < 3; i++) {
      host({ position: state.position + 2 });
      await pass(POLL_MS);
    }
    expect(audio.el.paused).toBe(false);

    vi.mocked(sendSessionCommand).mockRejectedValueOnce(new ApiError(403, 'no'));
    await expect(follower.control('pause')).rejects.toThrow('no');
    await pass(0);
    expect(audio.el.paused).toBe(false);
  });

  it('sends nothing for who may not', async () => {
    await join();
    await follower.control('pause');
    expect(sendSessionCommand).not.toHaveBeenCalled();
    expect(audio.el.paused).toBe(false);
  });

  it('makes up for a little by playing faster or slower', async () => {
    await join();
    audio.el.currentTime = audio.now() - 0.5;
    audio.jumps.length = 0;
    audio.rates.length = 0;
    await pass(POLL_MS);
    expect(audio.el.playbackRate).toBeCloseTo(1.04);
    await pass(30_000);
    // Once, and for exactly as long as it takes.
    expect(audio.rates).toEqual([1.04, 1]);
    expect(Math.abs(off())).toBeLessThan(0.05);
    expect(audio.jumps).toEqual([]);
  });

  it('does not react to every report of a host whose browser tells its place roughly', async () => {
    host({ position: 20 });
    await join();
    audio.jumps.length = audio.rates.length = 0;
    const from = Date.now();
    for (let i = 0; i < 30; i++) {
      await pass(5000);
      // Up to 0.6 seconds behind where it is.
      host({ position: 20 + (Date.now() - from) / 1000 - [0, 0.5, 0.1, 0.6, 0.3, 0.2][i % 6] });
    }
    expect(audio.jumps).toEqual([]);
    expect(audio.rates.length).toBeLessThanOrEqual(2);
  });

  it('jumps ahead by what loading takes, rather than again and again', async () => {
    audio.loaded = 0;
    audio.seekCost = 2.5;
    await join();
    await pass(20_000);
    expect(audio.jumps.length).toBeLessThanOrEqual(2);
    expect(Math.abs(off())).toBeLessThan(0.3);
    audio.jumps.length = 0;
    host({ position: 150 });
    await pass(8000);
    expect(audio.jumps).toHaveLength(1);
    expect(Math.abs(off())).toBeLessThan(0.3);
  });

  it('hears of what the host does as soon as the server does', async () => {
    let version = 1;
    let news = () => {};
    host({ version: '1' });
    vi.mocked(getSharedSession).mockImplementation(async (_, known) => {
      const from = Date.now();
      if (known === String(version)) await Promise.race([new Promise<void>((r) => (news = r)), new Promise((r) => setTimeout(r, 8000))]);
      return { ...(await answer()), waited_ms: Date.now() - from };
    });
    await join();
    const tell = (patch: Partial<JoinedSession>) => {
      host({ ...patch, version: String(++version) });
      news();
    };
    await pass(700);
    tell({ is_playing: false, position: 54.7 });
    await pass(0);
    expect(audio.el.paused).toBe(true);
    await pass(20_000);
    // Not asked more often than it has to be, and the wait doesn't count for the clock.
    expect(vi.mocked(getSharedSession).mock.calls.length).toBeLessThanOrEqual(5);
    tell({ is_playing: true });
    await pass(0);
    expect(audio.el.paused).toBe(false);
    expect(off()).toBeCloseTo(0);
  });

  it('asks every now and then when too many wait at the server', async () => {
    host({ version: '1' });
    await join();
    vi.mocked(getSharedSession).mockClear();
    await pass(5 * POLL_MS);
    expect(vi.mocked(getSharedSession).mock.calls.length).toBeLessThanOrEqual(6);
  });

  it('starts the next track from its beginning when loading it took a moment', async () => {
    host({ position: 190 });
    await join();
    await pass(10_000);
    audio.jumps.length = 0;
    audio.el.dispatchEvent(new Event('ended'));
    // The host's player got there, too, and had to load as well.
    host({ track: track(2), next_track: null, position: 0.4 });
    await pass(POLL_MS);
    expect(snap.track?.id).toBe(2);
    expect(audio.jumps).toEqual([]);
  });

  it('goes on to the next track by itself, without being taken back', async () => {
    // Half a second ahead, so it is done before the host's player is.
    host({ position: 190, recorded_at_ms: serverNow() });
    await join();
    await pass(9500);
    audio.el.currentTime = 200;
    audio.el.pause();
    audio.el.dispatchEvent(new Event('ended'));
    await pass(0);
    expect(audio.el.getAttribute('src')).toBe('/track/2/stream/');
    host({ position: 199.5 });
    await pass(POLL_MS);
    expect(audio.el.getAttribute('src')).toBe('/track/2/stream/');
    expect(snap.track?.id).toBe(2);
    host({ track: track(2), next_track: null, position: 1.5 });
    await pass(POLL_MS);
    expect(Math.abs(off())).toBeLessThan(1);
    // Back to the one before: that is the host's doing.
    host({ track: track(1), position: 10 });
    await pass(POLL_MS);
    expect(snap.track?.id).toBe(1);
  });

  it('waits for a tap when the browser wants one', async () => {
    audio.refuse = true;
    await join();
    expect(snap).toMatchObject({ blocked: true, isPlaying: false });
    await pass(2 * POLL_MS);
    audio.refuse = false;
    follower.listen();
    await pass(0);
    expect(snap).toMatchObject({ blocked: false, isPlaying: true });
    expect(off()).toBeCloseTo(0);
  });

  it('says so when the system stopped the sound', async () => {
    await join();
    audio.el.pause();
    await pass(0);
    expect(snap).toMatchObject({ blocked: true, isPlaying: false });
    await pass(3 * POLL_MS);
    expect(audio.el.paused).toBe(true);
    // There is nothing to hear when the host paused, too.
    host({ is_playing: false });
    await pass(POLL_MS);
    expect(snap.blocked).toBe(false);
    // Going on still takes the tap.
    host({ is_playing: true });
    await pass(2 * POLL_MS);
    expect(snap.blocked).toBe(true);
    expect(audio.el.paused).toBe(true);
    follower.listen();
    await pass(0);
    expect(snap).toMatchObject({ blocked: false, isPlaying: true });
  });

  it('does not say it plays when the host stopped at another track, or at none', async () => {
    await join();
    host({ track: track(2), next_track: null, position: 0, is_playing: false });
    await pass(POLL_MS);
    expect(snap).toMatchObject({ isPlaying: false, track: { id: 2 } });
    host({ is_playing: true });
    await pass(POLL_MS);
    expect(snap.isPlaying).toBe(true);
    host({ track: null, is_playing: false });
    await pass(POLL_MS);
    expect(snap).toMatchObject({ isPlaying: false, track: null });
  });

  it('stays in a session that was asked for twice', async () => {
    const both = [follower.join(7, '1'), follower.join(7, '1')];
    await pass(0);
    await Promise.all(both);
    expect(snap.session?.id).toBe(7);
    expect(leaveSharedSession).not.toHaveBeenCalled();
  });

  it('goes back also when two others in a row are over, and leaves that one, too', async () => {
    await join();
    let back = true;
    vi.mocked(joinSharedSession).mockImplementation(async (id) => {
      if (id !== 7) throw new ApiError(404, 'This shared session has ended.');
      if (!back) await new Promise(() => {});
      return answer();
    });
    await Promise.allSettled([follower.join(8, '1'), follower.join(9, '1')]);
    expect(snap.session?.id).toBe(7);
    back = false;
    void follower.join(8, '1').catch(() => {});
    follower.leave();
    expect(leaveSharedSession).toHaveBeenCalledWith(7);
  });

  it('goes back to the session it was in when another is over', async () => {
    await join();
    vi.mocked(joinSharedSession).mockImplementation(async (id) => {
      if (id === 8) throw new ApiError(404, 'This shared session has ended.');
      return answer();
    });
    await expect(follower.join(8, '1')).rejects.toThrow('has ended');
    await pass(0);
    expect(snap).toMatchObject({ session: { id: 7 }, isPlaying: true });
    expect(leaveSharedSession).not.toHaveBeenCalled();
  });

  it('tries again to load a track', async () => {
    audio.isBroken = true;
    await join();
    await pass(8000);
    expect(snap.failed).toBe(true);
    audio.isBroken = false;
    await pass(8000);
    expect(snap).toMatchObject({ failed: false, isPlaying: true });
    expect(off()).toBeCloseTo(0);
  });

  it('is silent while the host plays nothing', async () => {
    host({ track: null, next_track: null, is_playing: false });
    await join();
    expect(snap.track).toBeNull();
    expect(audio.el.getAttribute('src')).toBeNull();
    host({ track: track(1), is_playing: true, position: 0 });
    await pass(POLL_MS);
    expect(snap).toMatchObject({ isPlaying: true, track: { id: 1 } });
  });

  it('ends with the session, but not with the connection', async () => {
    await join();
    vi.mocked(getSharedSession).mockRejectedValue(new TypeError('offline'));
    await pass(3 * POLL_MS);
    expect(snap.isPlaying).toBe(true);
    vi.mocked(getSharedSession).mockRejectedValue(new ApiError(404, 'over'));
    await pass(POLL_MS);
    expect(endings).toEqual(['over']);
    expect(snap).toMatchObject({ session: null, isPlaying: false });
    expect(audio.el.paused).toBe(true);
    expect(leaveSharedSession).not.toHaveBeenCalled();
  });

  it('leaves for good, also while it is still joining', async () => {
    await join();
    follower.leave();
    expect(leaveSharedSession).toHaveBeenCalledWith(7);
    expect(snap.session).toBeNull();
    vi.mocked(getSharedSession).mockClear();
    await pass(3 * POLL_MS);
    expect(getSharedSession).not.toHaveBeenCalled();

    const joining = follower.join(8, '1');
    follower.leave();
    await joining;
    expect(leaveSharedSession).toHaveBeenLastCalledWith(8);
    expect(snap.session).toBeNull();
  });
});
