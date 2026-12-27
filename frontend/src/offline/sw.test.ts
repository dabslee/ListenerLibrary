// @vitest-environment node
// Tests for the helpers inside public/sw.js (request routing, Range
// handling, shell asset discovery, network-first timeouts). The worker is a
// classic script, so it is evaluated here with a stub `self`, fake `fetch`
// and `caches`, and its top-level functions returned. Node's own fetch
// globals (Request, Response, Blob) stand in for the worker's.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface Range {
  start: number;
  end: number;
}
interface AudioRecord {
  blob: Blob;
  contentType?: string;
}
type WaitUntil = (p: Promise<unknown>) => void;
interface SwInternals {
  routeRequest(request: Request, url: URL, origin: string): string | null;
  parseRange(header: string | null, total: number): Range | null;
  buildAudioResponse(request: Request, record: AudioRecord): Response;
  isPlayableRecord(record: AudioRecord | undefined): boolean;
  shellAssetUrls(html: string): string[];
  cssFontUrls(css: string, cssUrl: string): string[];
  handleApi(request: Request, waitUntil: WaitUntil): Promise<Response>;
  handleAudio(request: Request): Promise<Response>;
  handleNavigation(request: Request): Promise<Response>;
  handleStatic(request: Request, waitUntil: WaitUntil): Promise<Response>;
  handleSession(request: Request): Promise<Response>;
  handleBook(request: Request): Promise<Response>;
  SHELL_CACHE: string;
  API_CACHE: string;
  BOOK_CACHE: string;
}

const ORIGIN = 'https://ll.example';

// ---- fake fetch + Cache Storage (swapped per test through `env`) -------------

type FakeCache = Map<string, { body: ArrayBuffer; status: number; headers: Headers }>;
const env = {
  fetch: (async () => {
    throw new TypeError('no fetch stubbed');
  }) as (req: Request) => Promise<Response>,
  stores: new Map<string, FakeCache>(),
  // Who has access to the saved track, and who is signed in.
  users: [1] as number[] | undefined,
  viewer: '1' as string | null,
};
const keyOf = (r: Request | string) => (typeof r === 'string' ? new URL(r, ORIGIN).href : r.url);
const fakeCaches = {
  async open(name: string) {
    let m = env.stores.get(name);
    if (!m) env.stores.set(name, (m = new Map()));
    const cache = m;
    return {
      async match(r: Request | string) {
        const e = cache.get(keyOf(r));
        return e ? new Response(e.body.slice(0), { status: e.status, headers: e.headers }) : undefined;
      },
      async put(r: Request | string, resp: Response) {
        cache.set(keyOf(r), { body: await resp.arrayBuffer(), status: resp.status, headers: resp.headers });
      },
      async delete(r: Request | string) {
        return cache.delete(keyOf(r));
      },
      async keys() {
        return [...cache.keys()].map((url) => new Request(url));
      },
    };
  },
};

function loadWorker(): { sw: SwInternals; imported: string[]; events: string[] } {
  const source = readFileSync(fileURLToPath(new URL('../../public/sw.js', import.meta.url)), 'utf8');
  const imported: string[] = [];
  const events: string[] = [];
  const self = {
    location: new URL(`${ORIGIN}/sw.js`),
    addEventListener: (type: string) => events.push(type),
    OfflineDB: {
      getAudio: async () => ({ blob: new Blob(['saved']), contentType: 'audio/mpeg' }),
      getTrack: async () => ({ users: env.users }),
      getSync: async () => ({ userId: env.viewer }),
    },
  };
  const importScripts = (url: string) => imported.push(url);
  const factory = new Function(
    'self',
    'importScripts',
    'fetch',
    'caches',
    `${source}\nreturn { routeRequest, parseRange, buildAudioResponse, isPlayableRecord, shellAssetUrls, cssFontUrls,
      handleApi, handleAudio, handleNavigation, handleStatic, handleSession, handleBook, SHELL_CACHE, API_CACHE, BOOK_CACHE };`,
  ) as (s: typeof self, i: typeof importScripts, f: typeof env.fetch, c: typeof fakeCaches) => SwInternals;
  const fetchProxy = (req: Request) => env.fetch(req);
  return { sw: factory(self, importScripts, fetchProxy, fakeCaches), imported, events };
}

const { sw, imported, events } = loadWorker();

function route(path: string, init: { method?: string; mode?: 'navigate' } = {}): string | null {
  const url = new URL(path, ORIGIN);
  // Node's Request refuses mode 'navigate', so fake just the fields routeRequest reads.
  const request = { method: init.method ?? 'GET', mode: init.mode ?? 'cors' } as Request;
  return sw.routeRequest(request, url, ORIGIN);
}

describe('worker setup', () => {
  it('loads the shared IndexedDB helper and listens for lifecycle + fetch', () => {
    expect(imported).toEqual(['/static/sw-offline-db.js']);
    expect(events).toEqual(expect.arrayContaining(['install', 'activate', 'fetch']));
  });
});

describe('routeRequest', () => {
  it('serves saved audio from IndexedDB and artwork cache-first', () => {
    expect(route('/track/12/stream/')).toBe('audio');
    expect(route('/track/12/stream')).toBe('audio');
    expect(route('/media/icons/a.png')).toBe('media');
  });

  it('never intercepts non-GET or cross-origin requests', () => {
    expect(route('/api/tracks/', { method: 'POST' })).toBeNull();
    expect(route('/track/1/stream/', { method: 'HEAD' })).toBeNull();
    expect(sw.routeRequest({ method: 'GET', mode: 'cors' } as Request, new URL('https://cdn.example/x.js'), ORIGIN)).toBeNull();
  });

  it('caches API reads except live, auth and search endpoints', () => {
    expect(route('/api/tracks/?page=2')).toBe('api');
    expect(route('/api/playlists/5/')).toBe('api');
    expect(route('/api/ebooks/3/content/')).toBe('book');
    expect(route('/api/playlists/5/ebook/sync/')).toBe('book');
    expect(route('/api/tracks/5/ebook/sync/')).toBe('book');
    // Not 'api', which would store them.
    expect(route('/api/ebooks/3/annotations/')).toBe('book');
    for (const method of ['PUT', 'DELETE']) {
      expect(route('/api/ebooks/3/annotations/6f1c1d9e-0f0a-4a53-9d2b-1f0f6f9f7a01/', { method })).toBeNull();
      expect(route('/api/ebooks/3/reading/', { method })).toBeNull();
    }
    // Never cached, only given a deadline.
    expect(route('/api/session/')).toBe('session');
    expect(route('/api/playback/')).toBeNull();
    expect(route('/api/friends/')).toBeNull();
    expect(route('/api/shared-sessions/3/')).toBeNull();
    expect(route('/api/playlists/3/shares/')).toBeNull();
    expect(route('/api/playlists/3/friends/')).toBeNull();
    expect(route('/api/transcripts/search/?q=hi')).toBeNull();
    expect(route('/api/tracks/?search=abc')).toBeNull();
  });

  it('answers SPA navigations with the shell but leaves Django pages alone', () => {
    expect(route('/', { mode: 'navigate' })).toBe('navigate');
    expect(route('/playlists/3/', { mode: 'navigate' })).toBe('navigate');
    expect(route('/downloads/', { mode: 'navigate' })).toBe('navigate');
    expect(route('/admin/', { mode: 'navigate' })).toBeNull();
    expect(route('/accounts/password_change/', { mode: 'navigate' })).toBeNull();
    expect(route('/track/4/download/', { mode: 'navigate' })).toBeNull();
    expect(route('/track/4/transcript/export/', { mode: 'navigate' })).toBeNull();
    expect(route('/ebook/4/download/', { mode: 'navigate' })).toBeNull();
  });

  it('serves only content-hashed bundles cache-first', () => {
    expect(route('/static/assets/index-abc123.js')).toBe('asset');
    expect(route('/static/assets/fa-solid-900-abc.woff2')).toBe('asset');
    // Unhashed: a backend-only deploy can change them under the same name.
    expect(route('/static/images/logo.png')).toBe('static');
    expect(route('/manifest.webmanifest')).toBe('static');
    // Django admin's own files are left to the network.
    expect(route('/static/admin/css/base.css')).toBeNull();
    expect(route('/static/admin/js/core.js')).toBeNull();
    expect(route('/sw.js')).toBeNull();
  });
});

describe('books', () => {
  const answer = (id: number, tracks: number[]) => Response.json({ id, tracks: tracks.map((track_id) => ({ track_id })) });
  const ask = async (path: string, init?: RequestInit) => sw.handleBook(new Request(ORIGIN + path, init));
  const offline = async () => {
    throw new TypeError('offline');
  };
  beforeEach(async () => {
    env.stores.clear();
    const cache = await fakeCaches.open(sw.BOOK_CACHE);
    await cache.put('/api/playlists/3/ebook/sync/', answer(7, [10, 11]));
    await cache.put('/api/ebooks/7/content/', new Response('saved'));
  });

  it('serves what never changes from the saved copy, and stores nothing itself', async () => {
    env.fetch = async () => new Response('network');
    expect(await (await ask('/api/ebooks/7/content/')).text()).toBe('saved');
    expect(await (await ask('/api/ebooks/8/content/')).text()).toBe('network');
    expect(env.stores.get(sw.BOOK_CACHE)!.size).toBe(2);
  });

  it('leaves the notes in a book to the server, and stores nothing of them', async () => {
    env.fetch = async () => new Response('notes');
    expect(await (await ask('/api/ebooks/7/annotations/')).text()).toBe('notes');
    expect([...env.stores.keys()]).toEqual([sw.BOOK_CACHE]);
    expect(env.stores.get(sw.BOOK_CACHE)!.size).toBe(2);
    env.fetch = offline;
    await expect(ask('/api/ebooks/7/annotations/')).rejects.toThrow('offline');
  });

  it('asks the server which book there is, and falls back to the saved one', async () => {
    env.fetch = async () => answer(8, []);
    expect((await (await ask('/api/playlists/3/ebook/sync/')).json()).id).toBe(8);
    env.fetch = offline;
    expect((await (await ask('/api/playlists/3/ebook/sync/')).json()).id).toBe(7);
    expect((await ask('/api/playlists/4/ebook/sync/')).type).toBe('error');
    await expect(ask('/api/playlists/3/ebook/sync/', { cache: 'reload' })).rejects.toThrow('offline');
  });

  it('finds the saved book of a track played on its own', async () => {
    env.fetch = offline;
    expect((await (await ask('/api/tracks/11/ebook/sync/')).json()).id).toBe(7);
    expect((await ask('/api/tracks/12/ebook/sync/')).type).toBe('error');
  });
});

describe('parseRange', () => {
  it('serves the whole body without a Range header', () => {
    expect(sw.parseRange(null, 100)).toBeNull();
    expect(sw.parseRange('bytes=0-', 0)).toBeNull();
  });

  it('handles open, closed and suffix ranges', () => {
    expect(sw.parseRange('bytes=0-', 100)).toEqual({ start: 0, end: 99 });
    expect(sw.parseRange('bytes=10-19', 100)).toEqual({ start: 10, end: 19 });
    expect(sw.parseRange('bytes=-30', 100)).toEqual({ start: 70, end: 99 });
    expect(sw.parseRange('bytes=-500', 100)).toEqual({ start: 0, end: 99 });
  });

  it('clamps instead of failing (media elements handle 416 poorly)', () => {
    expect(sw.parseRange('bytes=50-500', 100)).toEqual({ start: 50, end: 99 });
    expect(sw.parseRange('bytes=80-20', 100)).toEqual({ start: 0, end: 20 });
    expect(sw.parseRange('bytes=200-', 100)).toEqual({ start: 0, end: 99 });
    expect(sw.parseRange('garbage', 100)).toEqual({ start: 0, end: 99 });
  });
});

describe('buildAudioResponse', () => {
  const blob = new Blob([new Uint8Array(Array.from({ length: 100 }, (_, i) => i))], { type: 'audio/ogg' });
  const req = (range?: string) => new Request(`${ORIGIN}/track/1/stream/`, range ? { headers: { Range: range } } : {});

  it('returns the full body with Accept-Ranges when no range is asked', async () => {
    const resp = sw.buildAudioResponse(req(), { blob, contentType: 'audio/mpeg' });
    expect(resp.status).toBe(200);
    expect(resp.headers.get('Content-Type')).toBe('audio/mpeg');
    expect(resp.headers.get('Content-Length')).toBe('100');
    expect(resp.headers.get('Accept-Ranges')).toBe('bytes');
    expect((await resp.arrayBuffer()).byteLength).toBe(100);
  });

  it('returns a 206 slice with Content-Range', async () => {
    const resp = sw.buildAudioResponse(req('bytes=10-19'), { blob, contentType: 'audio/mpeg' });
    expect(resp.status).toBe(206);
    expect(resp.headers.get('Content-Range')).toBe('bytes 10-19/100');
    expect(resp.headers.get('Content-Length')).toBe('10');
    expect([...new Uint8Array(await resp.arrayBuffer())]).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  });

  it("falls back to the blob's type", () => {
    const resp = sw.buildAudioResponse(req('bytes=0-'), { blob });
    expect(resp.headers.get('Content-Type')).toBe('audio/ogg');
    expect(resp.headers.get('Content-Range')).toBe('bytes 0-99/100');
  });
});

describe('isPlayableRecord', () => {
  const blob = (type: string, size = 10) => new Blob([new Uint8Array(size)], { type });

  it('accepts audio, whatever type Django guessed', () => {
    expect(sw.isPlayableRecord({ blob: blob('audio/mpeg'), contentType: 'audio/mpeg' })).toBe(true);
    expect(sw.isPlayableRecord({ blob: blob(''), contentType: 'application/octet-stream' })).toBe(true);
    expect(sw.isPlayableRecord({ blob: blob('video/mp4') })).toBe(true);
  });

  it('rejects a saved login page / SPA shell, error bodies and empty blobs', () => {
    expect(sw.isPlayableRecord({ blob: blob('text/html'), contentType: 'text/html; charset=utf-8' })).toBe(false);
    expect(sw.isPlayableRecord({ blob: blob('text/html') })).toBe(false);
    expect(sw.isPlayableRecord({ blob: blob(''), contentType: 'application/json' })).toBe(false);
    expect(sw.isPlayableRecord({ blob: blob('audio/mpeg', 0), contentType: 'audio/mpeg' })).toBe(false);
    expect(sw.isPlayableRecord(undefined)).toBe(false);
  });
});

describe('network-first handlers', () => {
  /** A fetch whose answer the test releases by hand (or never). */
  function pendingFetch() {
    let resolve!: (r: Response) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<Response>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    env.fetch = vi.fn(() => promise);
    return { resolve, reject };
  }
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  async function seed(cacheName: string, url: string, resp: Response) {
    await (await fakeCaches.open(cacheName)).put(url, resp);
  }
  const apiReq = () => new Request(`${ORIGIN}/api/tracks/`);
  let waited: Promise<unknown>[];
  const waitUntil: WaitUntil = (p) => waited.push(p);

  beforeEach(() => {
    vi.useFakeTimers();
    env.stores.clear();
    waited = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('API: returns and caches a prompt network answer', async () => {
    env.fetch = vi.fn(async () => json({ v: 'fresh' }));
    const resp = await sw.handleApi(apiReq(), waitUntil);
    expect(await resp.json()).toEqual({ v: 'fresh' });
    expect(env.stores.get(sw.API_CACHE)?.has(`${ORIGIN}/api/tracks/`)).toBe(true);
  });

  it('API: serves the cached copy when the network stalls, then refreshes the cache', async () => {
    await seed(sw.API_CACHE, '/api/tracks/', json({ v: 'old' }));
    const net = pendingFetch();
    const pending = sw.handleApi(apiReq(), waitUntil);
    let settled = false;
    void pending.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(3900);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(await (await pending).json()).toEqual({ v: 'old' });

    // The late answer still lands in the cache (kept alive by waitUntil).
    net.resolve(json({ v: 'new' }));
    await Promise.all(waited);
    const cached = await (await fakeCaches.open(sw.API_CACHE)).match('/api/tracks/');
    expect(await cached!.json()).toEqual({ v: 'new' });
  });

  it('API: with nothing cached, keeps waiting for a slow network', async () => {
    const net = pendingFetch();
    const pending = sw.handleApi(apiReq(), waitUntil);
    await vi.advanceTimersByTimeAsync(10000);
    net.resolve(json({ v: 'slow' }));
    expect(await (await pending).json()).toEqual({ v: 'slow' });
  });

  it('API: a network error falls back to the cache, else fails like the network', async () => {
    env.fetch = vi.fn(async () => {
      throw new TypeError('offline');
    });
    expect((await sw.handleApi(apiReq(), waitUntil)).type).toBe('error');
    await seed(sw.API_CACHE, '/api/tracks/', json({ v: 'old' }));
    expect(await (await sw.handleApi(apiReq(), waitUntil)).json()).toEqual({ v: 'old' });
  });

  it('a gateway error (the app restarting behind nginx) uses the cached copy, if there is one', async () => {
    env.fetch = vi.fn(async () => json('<h1>502</h1>', 502));
    expect((await sw.handleApi(apiReq(), waitUntil)).status).toBe(502);
    await seed(sw.API_CACHE, '/api/tracks/', json({ v: 'old' }));
    expect(await (await sw.handleApi(apiReq(), waitUntil)).json()).toEqual({ v: 'old' });
    await seed(sw.SHELL_CACHE, '/', new Response('shell'));
    expect(await (await sw.handleNavigation(new Request(`${ORIGIN}/tracks/`))).text()).toBe('shell');
  });

  it('API: a 401 drops the cached copy', async () => {
    await seed(sw.API_CACHE, '/api/tracks/', json({ v: 'old' }));
    env.fetch = vi.fn(async () => json({ detail: 'no' }, 401));
    expect((await sw.handleApi(apiReq(), waitUntil)).status).toBe(401);
    await Promise.all(waited);
    expect(env.stores.get(sw.API_CACHE)?.size).toBe(0);
  });

  it('audio: plays the saved copy, but downloads the one on the server', async () => {
    env.fetch = vi.fn(async () => new Response('new'));
    const url = `${ORIGIN}/track/1/stream/`;
    expect(await (await sw.handleAudio(new Request(url))).text()).toBe('saved');
    expect(await (await sw.handleAudio(new Request(url, { cache: 'reload' }))).text()).toBe('new');
  });

  it('audio: leaves a saved copy the user has no access to for the server to refuse', async () => {
    env.fetch = vi.fn(async () => new Response('', { status: 404 }));
    const play = async (users: number[] | undefined, viewer: string | null) => {
      Object.assign(env, { users, viewer });
      return (await sw.handleAudio(new Request(`${ORIGIN}/track/1/stream/`))).status;
    };
    expect(await play([1], '2')).toBe(404);
    expect(await play([1], null)).toBe(404);
    expect(await play(undefined, '1')).toBe(404);
    expect(await play([2, 1], '1')).toBe(200);
  });

  it('navigation: serves the cached shell when the network stalls', async () => {
    await seed(sw.SHELL_CACHE, '/', new Response('<!doctype html>shell', { headers: { 'Content-Type': 'text/html' } }));
    pendingFetch();
    const pending = sw.handleNavigation(new Request(`${ORIGIN}/playlists/3/`));
    await vi.advanceTimersByTimeAsync(4000);
    expect(await (await pending).text()).toBe('<!doctype html>shell');
  });

  it('navigation: offline with no shell gives a 503 page', async () => {
    env.fetch = vi.fn(async () => {
      throw new TypeError('offline');
    });
    const resp = await sw.handleNavigation(new Request(`${ORIGIN}/`));
    expect(resp.status).toBe(503);
  });

  it('static: network-first so a changed logo shows, precached copy offline', async () => {
    await seed(sw.SHELL_CACHE, '/static/images/logo.png', new Response('old-logo'));
    env.fetch = vi.fn(async () => new Response('new-logo'));
    const req = () => new Request(`${ORIGIN}/static/images/logo.png`);
    expect(await (await sw.handleStatic(req(), waitUntil)).text()).toBe('new-logo');

    env.fetch = vi.fn(async () => {
      throw new TypeError('offline');
    });
    expect(await (await sw.handleStatic(req(), waitUntil)).text()).toBe('new-logo');
  });

  it('session probe: passes a prompt answer through uncached', async () => {
    env.fetch = vi.fn(async () => json({ authenticated: true }));
    const resp = await sw.handleSession(new Request(`${ORIGIN}/api/session/`));
    expect(await resp.json()).toEqual({ authenticated: true });
    expect(env.stores.size).toBe(0);
  });

  it('session probe: fails like a network error when it stalls, so the app falls back to the remembered user', async () => {
    pendingFetch();
    const pending = sw.handleSession(new Request(`${ORIGIN}/api/session/`));
    let settled = false;
    void pending.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(5000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await pending).type).toBe('error');
  });
});

describe('shell asset discovery', () => {
  it('finds the hashed bundles index.html references', () => {
    const html = `<!doctype html><html><head>
      <script type="module" crossorigin src="/static/assets/index-AbC12.js"></script>
      <link rel="modulepreload" crossorigin href="/static/assets/vendor-x9.js">
      <link rel="stylesheet" crossorigin href="/static/assets/index-Zz.css">
      <link rel="icon" href="/static/images/logo.png">
      </head></html>`;
    expect(sw.shellAssetUrls(html).sort()).toEqual([
      '/static/assets/index-AbC12.js',
      '/static/assets/index-Zz.css',
      '/static/assets/vendor-x9.js',
    ]);
  });

  it('resolves woff2 fonts against their stylesheet', () => {
    const css = `@font-face{src:url(/static/assets/fa-solid-900-abc.woff2) format("woff2"),url(./fa.ttf)}
      @font-face{src:url("fa-brands-400-def.woff2?v=6") format("woff2")}`;
    expect(sw.cssFontUrls(css, `${ORIGIN}/static/assets/index-Zz.css`).sort()).toEqual([
      '/static/assets/fa-brands-400-def.woff2',
      '/static/assets/fa-solid-900-abc.woff2',
    ]);
  });
});
