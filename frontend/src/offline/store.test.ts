import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OfflineTrack } from './db';
import {
  createOfflineStore,
  downloadWarningText,
  percentText,
  summarizePlaylist,
  toDownloadTrack,
  type ChannelLike,
  type ChannelMessage,
  type DownloadTrack,
  type OfflineDBLike,
  type OfflineSnapshot,
  type OfflineStore,
  type ProgressEntry,
} from './store';

// ---- fakes ------------------------------------------------------------------

function fakeDB() {
  const tracks = new Map<number, OfflineTrack>();
  const audio = new Map<string, { blob: Blob; contentType: string }>();
  const db: OfflineDBLike = {
    keyFor: (url) => `http://localhost${url}`,
    getTracks: async () => [...tracks.values()],
    getTrack: async (id) => tracks.get(id),
    putTrack: async (t) => {
      tracks.set(t.id, t);
    },
    putAudio: async (key, blob, contentType) => {
      audio.set(key, { blob, contentType });
    },
    deleteTrack: async (id, key) => {
      tracks.delete(id);
      if (key) audio.delete(key);
    },
    changeTracks: async (change) => {
      for (const t of [...tracks.values()]) {
        const next = change(t);
        if (next) tracks.set(t.id, next);
        else if (next === null) {
          tracks.delete(t.id);
          audio.delete(t.key);
        }
      }
    },
    setViewer: async () => {},
  };
  return { db, tracks, audio };
}

function fakeChannel() {
  const sent: ChannelMessage[] = [];
  const channel: ChannelLike = {
    postMessage: (m) => sent.push(m as ChannelMessage),
    onmessage: null,
  };
  const receive = (data: ChannelMessage) => channel.onmessage?.({ data } as MessageEvent);
  return { channel, sent, receive };
}

/** A streamed response whose chunks the test pushes by hand. */
function controllableResponse(total: number | null, contentType = 'audio/mpeg') {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const headers: Record<string, string> = { 'Content-Type': contentType };
  if (total != null) headers['Content-Length'] = String(total);
  return {
    response: new Response(body, { status: 200, headers }),
    push: (n: number) => controller.enqueue(new Uint8Array(n)),
    close: () => controller.close(),
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function track(id: number, extra: Partial<DownloadTrack> = {}): DownloadTrack {
  return toDownloadTrack({ id, name: `T${id}`, stream_url: `/track/${id}/stream/`, ...extra });
}

let stores: OfflineStore[] = [];
afterEach(() => {
  stores.forEach((s) => s.dispose());
  stores = [];
  vi.useRealTimers();
});

function setup(fetchImpl: typeof fetch) {
  const d = fakeDB();
  const ch = fakeChannel();
  let clock = 1000;
  const cacheIcon = vi.fn(async () => {});
  // What the server says: who asks, and the tracks they have access to.
  const server = { user_id: 1, track_ids: [] as number[] };
  const getAccess = vi.fn(async (_ids: number[]) => ({ ...server }));
  const store = createOfflineStore({
    db: d.db,
    getAccess,
    fetch: fetchImpl,
    channel: ch.channel,
    cacheIcon,
    now: () => clock,
  });
  stores.push(store);
  store.setViewer(1);
  return { store, server, getAccess, ...d, ...ch, cacheIcon, tick: (ms: number) => (clock += ms) };
}

// ---- tests ------------------------------------------------------------------

describe('saveTrack', () => {
  it('streams with progress, stores metadata + audio, broadcasts, caches the icon', async () => {
    const r = controllableResponse(1000);
    const fetchFn = vi.fn(async () => r.response);
    const s = setup(fetchFn);

    const done = s.store.saveTrack(track(5, { icon_url: '/media/i.png', type: 'podcast', duration: 61 }));
    await flush();
    expect(s.store.getSnapshot().progress.get(5)).toMatchObject({ local: true, fraction: null });
    expect(s.store.hasActiveLocalWork()).toBe(true);
    expect(downloadWarningText(s.store.getSnapshot())).toMatch(/^Saving 1 track — keep this tab open/);

    s.tick(200);
    r.push(400);
    await flush();
    expect(s.store.getSnapshot().progress.get(5)?.fraction).toBeCloseTo(0.4);

    // Throttled: a chunk within 150 ms of the last update doesn't publish...
    s.tick(10);
    r.push(100);
    await flush();
    expect(s.store.getSnapshot().progress.get(5)?.fraction).toBeCloseTo(0.4);
    // ...but the final chunk of a known size always does.
    s.tick(10);
    r.push(500);
    r.close();

    expect(await done).toBe('saved');
    const snap = s.store.getSnapshot();
    expect(snap.progress.size).toBe(0);
    expect(snap.savedIds.has(5)).toBe(true);
    expect(s.store.hasActiveLocalWork()).toBe(false);

    const saved = s.tracks.get(5)!;
    expect(saved).toMatchObject({
      id: 5,
      name: 'T5',
      type: 'podcast',
      duration: 61,
      stream_url: '/track/5/stream/',
      key: 'http://localhost/track/5/stream/',
      size: 1000,
    });
    expect(saved.savedAt).toBeTypeOf('number');
    const audio = s.audio.get('http://localhost/track/5/stream/')!;
    expect(audio.contentType).toBe('audio/mpeg');
    expect(audio.blob.size).toBe(1000);
    expect(s.cacheIcon).toHaveBeenCalledWith('/media/i.png');

    expect(s.sent[0]).toMatchObject({ type: 'progress', track: { id: 5 }, loaded: 0, total: 0, fraction: null });
    expect(s.sent.filter((m) => m.type === 'progress').map((m) => (m as { loaded: number }).loaded)).toEqual([0, 400, 1000]);
    expect(s.sent.at(-1)).toEqual({ type: 'end', id: 5, changed: true });
  });

  it('reports failure without saving', async () => {
    const s = setup(vi.fn(async () => new Response('nope', { status: 500 })));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await s.store.saveTrack(track(1))).toBe('failed');
    expect(s.tracks.size).toBe(0);
    expect(s.store.getSnapshot().progress.size).toBe(0);
    expect(s.sent.at(-1)).toEqual({ type: 'end', id: 1, changed: false });
  });

  it('refuses to store a login redirect / HTML page as audio (session ended)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // fetch followed the 302 to /login/, which the SPA serves as index.html.
    const loginPage = () => {
      const resp = new Response('<!DOCTYPE html><html></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
      Object.defineProperty(resp, 'redirected', { value: true });
      return resp;
    };
    const s = setup(vi.fn(async () => loginPage()));
    expect(await s.store.saveTrack(track(1))).toBe('failed');
    expect(s.tracks.size).toBe(0);
    expect(s.audio.size).toBe(0);
    expect(s.sent.at(-1)).toEqual({ type: 'end', id: 1, changed: false });

    // Same for an HTML (or JSON error) body without a redirect, and for an empty body.
    const html = setup(vi.fn(async () => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } })));
    expect(await html.store.saveTrack(track(2))).toBe('failed');
    const jsonErr = setup(vi.fn(async () => new Response('{}', { headers: { 'Content-Type': 'application/json' } })));
    expect(await jsonErr.store.saveTrack(track(3))).toBe('failed');
    const empty = setup(vi.fn(async () => new Response(new Uint8Array(0), { headers: { 'Content-Type': 'audio/mpeg' } })));
    expect(await empty.store.saveTrack(track(4))).toBe('failed');
    expect(html.audio.size + jsonErr.audio.size + empty.audio.size).toBe(0);
  });

  it('accepts audio whatever type Django guessed for the file', async () => {
    for (const type of ['audio/mpeg', 'audio/mp4', 'video/mp4', 'application/ogg', 'application/octet-stream']) {
      const s = setup(vi.fn(async () => new Response(new Uint8Array(4), { headers: { 'Content-Type': type } })));
      expect(await s.store.saveTrack(track(9))).toBe('saved');
      expect(s.audio.get('http://localhost/track/9/stream/')?.contentType).toBe(type);
    }
  });

  it('is busy while the same track downloads here or in another tab', async () => {
    const r = controllableResponse(10);
    const s = setup(vi.fn(async () => r.response));
    const first = s.store.saveTrack(track(1));
    expect(await s.store.saveTrack(track(1))).toBe('busy');
    r.push(10);
    r.close();
    expect(await first).toBe('saved');

    s.receive({ type: 'progress', track: track(2), loaded: 1, total: 4, fraction: 0.25 });
    expect(await s.store.saveTrack(track(2))).toBe('busy');
  });

  it('does not let a failed artwork cache fail the save', async () => {
    const s = setup(vi.fn(async () => new Response(new Uint8Array(3), { status: 200 })));
    s.cacheIcon.mockRejectedValueOnce(new Error('opaque'));
    expect(await s.store.saveTrack(track(3, { icon_url: '/media/x.png' }))).toBe('saved');
  });
});

describe('cross-tab mirroring', () => {
  it('mirrors remote progress, drops it on end, refreshes saved ids when changed', async () => {
    const s = setup(vi.fn());
    s.receive({ type: 'progress', track: track(7), loaded: 50, total: 100, fraction: 0.5 });
    expect(s.store.getSnapshot().progress.get(7)).toMatchObject({ local: false, fraction: 0.5 });
    expect(s.store.hasActiveLocalWork()).toBe(false);
    expect(downloadWarningText(s.store.getSnapshot())).toBeNull();

    // The other tab saved it into the shared database.
    s.tracks.set(7, { ...track(7), key: 'k7', users: [1] });
    s.receive({ type: 'end', id: 7, changed: true });
    expect(s.store.getSnapshot().progress.has(7)).toBe(false);
    await flush();
    expect(s.store.getSnapshot().savedIds.has(7)).toBe(true);
  });

  it('forgets remote downloads whose tab stopped reporting', () => {
    vi.useFakeTimers();
    const s = setup(vi.fn());
    s.receive({ type: 'progress', track: track(8), loaded: 1, total: 0, fraction: null });
    s.tick(10000);
    vi.advanceTimersByTime(5000);
    expect(s.store.getSnapshot().progress.has(8)).toBe(true);
    s.tick(6000);
    vi.advanceTimersByTime(5000);
    expect(s.store.getSnapshot().progress.has(8)).toBe(false);
  });

  it('notifies subscribers and loads saved tracks on first subscribe', async () => {
    const s = setup(vi.fn());
    s.tracks.set(1, { ...track(1), key: 'k1', users: [1] });
    const listener = vi.fn();
    const unsubscribe = s.store.subscribe(listener);
    await flush();
    expect(s.store.getSnapshot().loaded).toBe(true);
    expect(s.store.getSnapshot().savedIds.has(1)).toBe(true);
    expect(listener).toHaveBeenCalled();
    unsubscribe();
  });
});

describe('playlists', () => {
  it('saves pending tracks one at a time with run progress', async () => {
    const responses = new Map([2, 3, 4].map((id) => [id, controllableResponse(100)]));
    const fetchFn = vi.fn(async (url: RequestInfo | URL) => {
      const id = Number(/\/track\/(\d+)\//.exec(String(url))![1]);
      if (id === 4) return new Response('', { status: 404 });
      return responses.get(id)!.response;
    }) as unknown as typeof fetch;
    const s = setup(fetchFn);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    s.tracks.set(1, { ...track(1), key: 'k1', users: [1] }); // already saved: skipped
    const ids = [1, 2, 3, 4];

    const done = s.store.savePlaylist(ids.map((id) => track(id)));
    await flush();
    let snap = s.store.getSnapshot();
    expect(snap.runs).toHaveLength(1);
    expect(snap.runs[0]).toMatchObject({ total: 3, done: 0, currentId: 2 });
    expect(fetchFn).toHaveBeenCalledTimes(1); // sequential
    expect(downloadWarningText(snap)).toMatch(/^Saving playlist \(1\/3\)/);

    s.tick(500);
    responses.get(2)!.push(50);
    await flush();
    let summary = summarizePlaylist(s.store.getSnapshot(), ids);
    expect(summary).toMatchObject({ total: 4, savedCount: 1, downloadingCount: 1, allSaved: false });
    expect(summary.runCurrentFraction).toBeCloseTo(0.5);
    expect(summary.fraction).toBeCloseTo(0.5 / 3);

    responses.get(2)!.push(50);
    responses.get(2)!.close();
    await vi.waitFor(() => expect(s.store.getSnapshot().runs[0]?.currentId).toBe(3));
    snap = s.store.getSnapshot();
    expect(downloadWarningText(snap)).toMatch(/^Saving playlist \(2\/3\)/);
    summary = summarizePlaylist(snap, ids);
    expect(summary.savedCount).toBe(2);
    expect(summary.fraction).toBeCloseTo(1 / 3);

    responses.get(3)!.push(100);
    responses.get(3)!.close();
    expect(await done).toEqual({ attempted: 3, failed: 1 });
    snap = s.store.getSnapshot();
    expect(snap.runs).toHaveLength(0);
    expect([...snap.savedIds].sort()).toEqual([1, 2, 3]);
    expect(summarizePlaylist(snap, ids)).toMatchObject({ savedCount: 3, allSaved: false, run: null, fraction: null });
  });

  it('returns null when everything is already saved', async () => {
    const s = setup(vi.fn());
    s.tracks.set(1, { ...track(1), key: 'k1', users: [1] });
    expect(await s.store.savePlaylist([track(1)])).toBeNull();
    expect(summarizePlaylist(s.store.getSnapshot(), [1])).toMatchObject({ allSaved: true, savedCount: 1 });
  });

  it('removes every saved track of the list and tells other tabs', async () => {
    const s = setup(vi.fn());
    s.tracks.set(1, { ...track(1), key: 'k1', users: [1] });
    s.tracks.set(2, { ...track(2), key: 'k2', users: [1] });
    s.tracks.set(9, { ...track(9), key: 'k9', users: [1] });
    s.audio.set('k1', { blob: new Blob(['a']), contentType: 'audio/mpeg' });
    await s.store.removePlaylist([1, 2, 3]);
    expect([...s.tracks.keys()]).toEqual([9]);
    expect(s.audio.has('k1')).toBe(false);
    expect(s.sent.at(-1)).toEqual({ type: 'end', id: null, changed: true });
    expect([...s.store.getSnapshot().savedIds]).toEqual([9]);
  });

  it('removeTrack deletes metadata and audio', async () => {
    const s = setup(vi.fn());
    s.tracks.set(1, { ...track(1), key: 'k1', users: [1] });
    s.audio.set('k1', { blob: new Blob(['a']), contentType: 'audio/mpeg' });
    await s.store.removeTrack(1);
    expect(s.tracks.size).toBe(0);
    expect(s.audio.size).toBe(0);
  });
});

describe('helpers', () => {
  const entry = (local: boolean, fraction: number | null): ProgressEntry => ({
    track: track(1),
    loaded: 0,
    total: 0,
    fraction,
    local,
    updatedAt: 0,
  });
  const snap = (over: Partial<OfflineSnapshot>): OfflineSnapshot => ({
    loaded: true,
    tracks: [],
    savedIds: new Set(),
    progress: new Map(),
    runs: [],
    ...over,
  });

  it('percentText', () => {
    expect(percentText(null)).toBe('…');
    expect(percentText(0.456)).toBe('46%');
  });

  it('downloadWarningText counts local downloads and playlist runs', () => {
    expect(downloadWarningText(snap({ progress: new Map([[1, entry(false, 0.1)]]) }))).toBeNull();
    expect(
      downloadWarningText(snap({ progress: new Map([[1, entry(true, 0.1)], [2, entry(true, null)]]) })),
    ).toMatch(/^Saving 2 tracks —/);
    const run = { trackIds: [1], done: 2, total: 2, currentId: 1 };
    expect(downloadWarningText(snap({ runs: [run] }))).toMatch(/^Saving playlist \(2\/2\)/);
    expect(downloadWarningText(snap({ runs: [run, run] }))).toMatch(/^Saving 2 playlists/);
  });

  it('summarizePlaylist averages individual downloads outside a run', () => {
    const s = snap({
      savedIds: new Set([3]),
      progress: new Map([
        [1, entry(true, 0.2)],
        [2, entry(false, 0.6)],
        [4, entry(true, null)],
      ]),
    });
    const sum = summarizePlaylist(s, [1, 2, 3, 4, 4]);
    expect(sum).toMatchObject({ total: 4, savedCount: 1, downloadingCount: 3, run: null });
    expect(sum.fraction).toBeCloseTo(0.4);
    expect(summarizePlaylist(snap({}), [])).toMatchObject({ total: 0, allSaved: false, fraction: null });
  });

  it('toDownloadTrack keeps only download fields', () => {
    expect(
      toDownloadTrack({ id: '4', name: 'x', artist: '', icon_url: '', stream_url: '/s', type: 'podcast', duration: '12.5' }),
    ).toEqual({ id: 4, name: 'x', artist: null, icon_url: null, stream_url: '/s', type: 'podcast', duration: 12.5 });
  });
});

describe('updateSaved', () => {
  it('brings saved tracks up to date, and only those', async () => {
    const s = setup(vi.fn(async () => new Response(new Uint8Array(10), { headers: { 'Content-Type': 'audio/mpeg' } })));
    await s.store.saveTrack(track(1, { type: 'song' }));
    const before = s.tracks.get(1)!;
    await s.store.updateSaved([track(1, { type: 'song' })]);
    expect(s.tracks.get(1)).toBe(before);
    await s.store.updateSaved([track(1, { type: 'audiobook', name: 'Chapter 1' }), track(2)]);
    expect(s.tracks.get(1)).toEqual({ ...before, type: 'audiobook', name: 'Chapter 1' });
    expect(s.tracks.has(2)).toBe(false);
    expect(s.store.getSnapshot().tracks[0].type).toBe('audiobook');
  });

  it('downloads a track again once its audio was replaced', async () => {
    let size = 10;
    const s = setup(vi.fn(async () => new Response(new Uint8Array(size), { headers: { 'Content-Type': 'audio/mpeg' } })));
    await s.store.saveTrack(track(1, { duration: 100 }));
    size = 25;
    // Converting it only changes the length a little.
    await s.store.updateSaved([track(1, { duration: 100.4 })]);
    expect(s.tracks.get(1)?.size).toBe(10);
    await s.store.updateSaved([track(1, { duration: 300 })]);
    expect(s.tracks.get(1)).toMatchObject({ size: 25, duration: 300 });
  });
});

describe('who sees a saved copy', () => {
  const ids = (s: ReturnType<typeof setup>) => s.store.getSnapshot().tracks.map((t) => t.id);
  const signIn = async (s: ReturnType<typeof setup>, user: number, access: number[]) => {
    Object.assign(s.server, { user_id: user, track_ids: access });
    s.store.setViewer(user);
    await flush();
  };

  it('only users with access to the track, and nobody when signed out', async () => {
    const s = setup(vi.fn());
    s.tracks.set(1, { ...track(1), key: 'k1', users: [1] });
    s.tracks.set(2, { ...track(2), key: 'k2', users: [1] });
    await s.store.refreshSaved();
    expect(ids(s)).toEqual([1, 2]);

    s.store.setViewer(null);
    expect(ids(s)).toEqual([]);

    // Track 2 is in a playlist shared with user 2, who need not download it.
    await signIn(s, 2, [2]);
    expect(ids(s)).toEqual([2]);
    expect(s.store.getSnapshot().savedIds.has(1)).toBe(false);

    await signIn(s, 1, [1, 2]);
    expect(ids(s)).toEqual([1, 2]);
  });

  it('keeps the last answer when the server cannot be reached', async () => {
    const s = setup(vi.fn());
    s.tracks.set(1, { ...track(1), key: 'k1', users: [1] });
    s.getAccess.mockRejectedValue(new TypeError('offline'));
    await s.store.checkAccess();
    expect(ids(s)).toEqual([1]);
  });

  it('ignores an answer about another user', async () => {
    const s = setup(vi.fn());
    s.tracks.set(1, { ...track(1), key: 'k1', users: [1] });
    s.server.user_id = 2;
    await s.store.checkAccess();
    expect(ids(s)).toEqual([1]);
  });

  it('deletes a copy once nobody here has access, and only then', async () => {
    const s = setup(vi.fn());
    s.tracks.set(1, { ...track(1), key: 'k1', users: [1] });
    s.tracks.set(2, { ...track(2), key: 'k2', users: [1, 2] });
    s.audio.set('k1', { blob: new Blob(['a']), contentType: 'audio/mpeg' });
    await s.store.checkAccess();
    expect(ids(s)).toEqual([]);
    expect([...s.tracks.keys()]).toEqual([2]);
    expect(s.tracks.get(2)?.users).toEqual([2]);
    expect(s.audio.size).toBe(0);
  });

  it('sorts out copies saved before this was kept, without deleting any', async () => {
    const s = setup(vi.fn());
    s.tracks.set(1, { ...track(1), key: 'k1' });
    s.tracks.set(2, { ...track(2), key: 'k2' });
    s.server.track_ids = [1];
    const done = s.store.checkAccess();
    await s.store.refreshSaved();
    expect(s.store.getSnapshot().loaded).toBe(false);
    await done;
    expect(s.store.getSnapshot().loaded).toBe(true);
    expect(ids(s)).toEqual([1]);
    await signIn(s, 2, [2]);
    expect(ids(s)).toEqual([2]);
  });

  it('stops a download when its user signs out', async () => {
    const r = controllableResponse(100);
    const s = setup(vi.fn(async () => r.response));
    const done = s.store.savePlaylist([track(1), track(2)]);
    await flush();
    s.store.setViewer(null);
    r.push(100);
    r.close();
    expect(await done).toBeNull();
    expect(s.tracks.size).toBe(0);
    expect(s.store.getSnapshot().progress.size).toBe(0);
  });
});
