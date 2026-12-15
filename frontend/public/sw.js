/*
 * ListenerLibrary service worker.
 *
 * Served by Django from the site root (/sw.js, with Service-Worker-Allowed: /
 * and Cache-Control: no-cache) so its scope covers the whole origin. Django
 * replaces __SW_VERSION__ with a hash of the built index.html, so every
 * deploy installs a fresh worker that precaches the new bundles.
 *
 * Responsibilities:
 *   1. Precache the SPA shell (/ plus the hashed bundles it references) so
 *      the app boots with no network; every SPA route falls back to it.
 *   2. Serve audio for tracks the user has saved for offline listening straight
 *      from IndexedDB, honoring HTTP Range requests (required by iOS Safari).
 *   3. Cache track artwork, and keep the last-seen API responses so the
 *      library and playlists still show while offline.
 */
importScripts('/static/sw-offline-db.js');

const VERSION = '__SW_VERSION__';
const SHELL_CACHE = 'll-shell-' + VERSION;
// Unversioned so cached artwork survives shell upgrades. Must match
// MEDIA_CACHE_NAME in src/offline/store.ts.
const MEDIA_CACHE = 'll-media';
// Unversioned too: a deploy activates the new worker while the user is online,
// and wiping this then would leave the library empty on the next offline
// launch. It is cleared on login/logout so one account's data never shows for
// another.
const API_CACHE = 'll-api';

// The shell document. Django returns the same index.html for every SPA route,
// so one cached copy under '/' serves them all.
const SHELL_URL = '/';
// Best-effort extras (not referenced by index.html's script/link tags).
const SHELL_EXTRAS = ['/static/images/logo.png', '/manifest.webmanifest'];

const STREAM_RE = /^\/track\/\d+\/stream\/?$/;

// API GETs that must always hit the network:
//   /api/session/   AuthContext treats a failed probe as "offline" and falls
//                   back to the user it remembered; a cached answer would hide
//                   that and could report a stale login.
//   /api/playback/  live cross-device sync state; a stale copy would make the
//                   player adopt an old position.
//   /api/transcripts/search/ and ?search= lists: one entry per keystroke,
//                   useless offline.
const API_NO_CACHE_RE = /^\/api\/(session|playback|update_playback_state|auth)\/|^\/api\/transcripts\/search\//;

// Navigations Django answers itself: its own pages (/admin/, password reset
// under /accounts/) and file downloads. Never answer them with the SPA shell.
const DJANGO_PAGE_RE = /^\/(admin|accounts)\/|^\/track\/\d+\/(download|transcript\/export)\/?$/;

/**
 * Which handler a request goes to; null passes it to the network untouched.
 * Only GETs are ever intercepted (non-GET requests are never cached).
 */
function routeRequest(request, url, origin) {
    if (request.method !== 'GET' || url.origin !== origin) return null;
    const path = url.pathname;
    if (STREAM_RE.test(path)) return 'audio';
    if (path.startsWith('/media/')) return 'media';
    if (path.startsWith('/api/')) {
        if (API_NO_CACHE_RE.test(path) || url.searchParams.get('search')) return null;
        return 'api';
    }
    if (request.mode === 'navigate') {
        return DJANGO_PAGE_RE.test(path) ? null : 'navigate';
    }
    if (path.startsWith('/static/') || path === '/manifest.webmanifest') return 'static';
    return null;
}

// Script/style URLs of the built bundles referenced by index.html.
function shellAssetUrls(html) {
    const urls = new Set();
    const re = /(?:src|href)="(\/static\/assets\/[^"]+\.(?:js|css))"/g;
    let m;
    while ((m = re.exec(html))) urls.add(m[1]);
    return Array.from(urls);
}

// woff2 fonts referenced by a stylesheet (Font Awesome), resolved against it.
function cssFontUrls(css, cssUrl) {
    const urls = new Set();
    const re = /url\(\s*['"]?([^'")]+\.woff2)(?:[?#][^'")]*)?['"]?\s*\)/g;
    let m;
    while ((m = re.exec(css))) urls.add(new URL(m[1], cssUrl).pathname);
    return Array.from(urls);
}

self.addEventListener('install', function (event) {
    event.waitUntil((async function () {
        const cache = await caches.open(SHELL_CACHE);
        // The shell and its bundles must all cache for install to succeed
        // (a failed install is retried on the next visit).
        const shellResp = await fetch(SHELL_URL, { cache: 'reload', credentials: 'same-origin' });
        if (!shellResp.ok) throw new Error('Shell fetch failed: HTTP ' + shellResp.status);
        const html = await shellResp.clone().text();
        const assets = shellAssetUrls(html);
        await cache.put(SHELL_URL, shellResp);
        await cache.addAll(assets);

        // Fonts and the extras are best-effort (fonts are also cached lazily
        // by the /static/ handler); a failure here must not abort installation.
        const fonts = [];
        await Promise.all(assets.filter(function (u) { return u.endsWith('.css'); }).map(async function (cssPath) {
            const resp = await cache.match(cssPath);
            if (resp) fonts.push.apply(fonts, cssFontUrls(await resp.text(), self.location.origin + cssPath));
        }));
        await Promise.all(fonts.concat(SHELL_EXTRAS).map(function (url) {
            return cache.add(url).catch(function () { /* ignore */ });
        }));
        self.skipWaiting();
    })());
});

self.addEventListener('activate', function (event) {
    event.waitUntil((async function () {
        // Drops the previous shell versions and the old template frontend's
        // caches; artwork and API data are kept.
        const keys = await caches.keys();
        await Promise.all(keys.map(function (key) {
            if (key !== SHELL_CACHE && key !== MEDIA_CACHE && key !== API_CACHE) {
                return caches.delete(key);
            }
        }));
        await self.clients.claim();
    })());
});

// Parse a Range header against a body of `total` bytes. Returns the
// inclusive [start, end] to serve, or null to serve the whole body. Lenient
// like the old worker: malformed or unsatisfiable ranges fall back to a
// valid range instead of a 416, which media elements handle poorly.
function parseRange(rangeHeader, total) {
    if (!rangeHeader || total <= 0) return null;
    const suffix = /bytes=-(\d+)/.exec(rangeHeader);
    if (suffix) {
        // "bytes=-N": the last N bytes.
        const n = Math.min(parseInt(suffix[1], 10) || 0, total);
        return n > 0 ? { start: total - n, end: total - 1 } : { start: 0, end: total - 1 };
    }
    const match = /bytes=(\d+)-(\d*)/.exec(rangeHeader);
    let start = match ? parseInt(match[1], 10) : 0;
    let end = (match && match[2]) ? parseInt(match[2], 10) : total - 1;
    if (isNaN(start) || start < 0) start = 0;
    if (isNaN(end) || end >= total) end = total - 1;
    if (start > end) start = 0;
    return { start: start, end: end };
}

// Build a (possibly partial) Response for a saved audio Blob, honoring Range.
function buildAudioResponse(request, record) {
    const blob = record.blob;
    const total = blob.size;
    const contentType = record.contentType || blob.type || 'application/octet-stream';
    const range = parseRange(request.headers.get('range'), total);

    if (!range) {
        return new Response(blob, {
            status: 200,
            headers: {
                'Content-Type': contentType,
                'Content-Length': String(total),
                'Accept-Ranges': 'bytes',
            },
        });
    }

    const chunk = blob.slice(range.start, range.end + 1);
    return new Response(chunk, {
        status: 206,
        statusText: 'Partial Content',
        headers: {
            'Content-Type': contentType,
            'Content-Range': 'bytes ' + range.start + '-' + range.end + '/' + total,
            'Content-Length': String(range.end - range.start + 1),
            'Accept-Ranges': 'bytes',
        },
    });
}

// Saved tracks come from IndexedDB. Everything else goes to the network as
// is and is never cached: audio files are large, the <audio> element fetches
// them with its own Range requests (which the Cache API can't store as 206s),
// and Django checks access on every request before nginx streams the file.
async function handleAudio(request) {
    try {
        const url = new URL(request.url);
        const key = url.origin + url.pathname;
        const record = await self.OfflineDB.getAudio(key);
        if (record && record.blob) {
            return buildAudioResponse(request, record);
        }
    } catch (e) {
        // Fall through to the network on any lookup error.
    }
    return fetch(request);
}

// Cache-first: serve from `cacheName`, else fetch and store successful
// responses. Used for artwork (so saved tracks show their icon offline) and
// for /static/ (hashed bundles are immutable; the rest change only with a
// deploy, which brings a new shell cache).
async function cacheFirst(request, cacheName) {
    const cache = await caches.open(cacheName);
    const cached = await cache.match(request);
    if (cached) return cached;
    try {
        const response = await fetch(request);
        if (response && response.ok) {
            cache.put(request, response.clone());
        }
        return response;
    } catch (e) {
        return Response.error();
    }
}

// Network-first for API reads, falling back to the last good response so the
// library, playlists and transcripts show while offline.
async function handleApi(request) {
    const cache = await caches.open(API_CACHE);
    try {
        const response = await fetch(request);
        if (response.ok) {
            cache.put(request, response.clone());
        } else if (response.status === 401 || response.status === 404) {
            cache.delete(request);
        }
        return response;
    } catch (e) {
        const cached = await cache.match(request);
        // Nothing cached: fail like the network did, so callers still see a
        // network error (not an HTTP status) and treat it as offline.
        return cached || Response.error();
    }
}

// Network-first for page navigations, falling back to the cached SPA shell,
// which routes client-side (so every SPA route opens offline).
async function handleNavigation(request) {
    try {
        return await fetch(request);
    } catch (e) {
        const cache = await caches.open(SHELL_CACHE);
        const shell = await cache.match(SHELL_URL);
        if (shell) return shell;
        return new Response('You are offline.', {
            status: 503,
            headers: { 'Content-Type': 'text/plain' },
        });
    }
}

self.addEventListener('fetch', function (event) {
    const request = event.request;
    const url = new URL(request.url);

    // Logging in or out switches whose data the API returns: drop the cached
    // responses (the request itself still goes to the network untouched).
    if (request.method === 'POST' && url.origin === self.location.origin &&
        /^\/api\/auth\/(login|logout|register)\/$/.test(url.pathname)) {
        event.waitUntil(caches.delete(API_CACHE));
        return;
    }

    switch (routeRequest(request, url, self.location.origin)) {
        case 'audio': event.respondWith(handleAudio(request)); break;
        case 'media': event.respondWith(cacheFirst(request, MEDIA_CACHE)); break;
        case 'api': event.respondWith(handleApi(request)); break;
        case 'navigate': event.respondWith(handleNavigation(request)); break;
        case 'static': event.respondWith(cacheFirst(request, SHELL_CACHE)); break;
        default: break; // network, untouched
    }
});
