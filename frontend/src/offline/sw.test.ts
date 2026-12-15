// @vitest-environment node
// Tests for the pure helpers inside public/sw.js (request routing, Range
// handling, shell asset discovery). The worker is a classic script, so it is
// evaluated here with a stub `self` and its top-level functions returned.
// Node's own fetch globals (Request, Response, Blob) stand in for the
// worker's.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

interface Range {
  start: number;
  end: number;
}
interface AudioRecord {
  blob: Blob;
  contentType?: string;
}
interface SwInternals {
  routeRequest(request: Request, url: URL, origin: string): string | null;
  parseRange(header: string | null, total: number): Range | null;
  buildAudioResponse(request: Request, record: AudioRecord): Response;
  shellAssetUrls(html: string): string[];
  cssFontUrls(css: string, cssUrl: string): string[];
}

const ORIGIN = 'https://ll.example';

function loadWorker(): { sw: SwInternals; imported: string[]; events: string[] } {
  const source = readFileSync(fileURLToPath(new URL('../../public/sw.js', import.meta.url)), 'utf8');
  const imported: string[] = [];
  const events: string[] = [];
  const self = {
    location: new URL(`${ORIGIN}/sw.js`),
    addEventListener: (type: string) => events.push(type),
  };
  const importScripts = (url: string) => imported.push(url);
  const factory = new Function(
    'self',
    'importScripts',
    `${source}\nreturn { routeRequest, parseRange, buildAudioResponse, shellAssetUrls, cssFontUrls };`,
  ) as (s: typeof self, i: typeof importScripts) => SwInternals;
  return { sw: factory(self, importScripts), imported, events };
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
    expect(route('/api/session/')).toBeNull();
    expect(route('/api/playback/')).toBeNull();
    expect(route('/api/transcripts/search/?q=hi')).toBeNull();
    expect(route('/api/tracks/?search=abc')).toBeNull();
  });

  it('answers SPA navigations with the shell but leaves Django pages alone', () => {
    expect(route('/', { mode: 'navigate' })).toBe('navigate');
    expect(route('/playlists/3/', { mode: 'navigate' })).toBe('navigate');
    expect(route('/downloads/', { mode: 'navigate' })).toBe('navigate');
    expect(route('/admin/', { mode: 'navigate' })).toBeNull();
    expect(route('/accounts/password_reset/', { mode: 'navigate' })).toBeNull();
    expect(route('/track/4/download/', { mode: 'navigate' })).toBeNull();
    expect(route('/track/4/transcript/export/', { mode: 'navigate' })).toBeNull();
  });

  it('serves static assets cache-first', () => {
    expect(route('/static/assets/index-abc123.js')).toBe('static');
    expect(route('/manifest.webmanifest')).toBe('static');
    expect(route('/sw.js')).toBeNull();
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
