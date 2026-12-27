/*
 * ListenerLibrary service worker.
 *
 * Served by Django from the site root (/sw.js, with Service-Worker-Allowed: /
 * and Cache-Control: no-cache) so its scope covers the whole origin. Django
 * replaces __SW_VERSION__ with a hash of the built index.html, so every
 * frontend deploy installs a fresh worker that precaches the new bundles.
 * A deploy that changes only the backend keeps the same version, so nothing
 * here may depend on a new version to pick up a changed file: only the
 * content-hashed bundles (/static/assets/) are served cache-first; other
 * static files go to the network first.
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
// Books saved for offline. Only src/offline/book.ts adds to it, so it always
// knows what is there. Cleared on login/logout, too.
const BOOK_CACHE = 'll-books';

// The shell document. Django returns the same index.html for every SPA route,
// so one cached copy under '/' serves them all.
const SHELL_URL = '/';
// Best-effort extras (not referenced by index.html's script/link tags).
const SHELL_EXTRAS = ['/static/images/logo.png', '/manifest.webmanifest'];

const BOOK_RE = /^\/api\/ebooks\/|^\/api\/(playlists|tracks)\/\d+\/ebook\//;
const STREAM_RE = /^\/track\/\d+\/stream\/?$/;

// How long a network-first request may take before the cached copy is used
// instead. Offline, fetch fails at once; this covers connections that are up
// but pass no traffic (captive Wi-Fi, one bar on a train), where fetch can
// hang for minutes and navigator.onLine stays true. With nothing cached the
// request keeps waiting for the network.
const NETWORK_TIMEOUT_MS = 4000;
// The session probe has no cached copy (see API_NO_CACHE_RE); past this it
// fails like a network error, which AuthContext treats as offline: it uses
// the user it remembered instead of rendering nothing until fetch gives up.
// API calls made after that still reach the server, and a 401 logs out.
const SESSION_TIMEOUT_MS = 6000;
const SESSION_PATH = '/api/session/';

// API GETs that must always hit the network:
//   /api/session/   AuthContext treats a failed probe as "offline" and falls
//                   back to the user it remembered; a cached answer would hide
//                   that and could report a stale login.
//   /api/playback/  live cross-device sync state; a stale copy would make the
//                   player adopt an old position.
//   /api/friends/, /api/shared-sessions/, a playlist's shares/ and friends/
//                   who listens to what now, who has access and where they
//                   are in a book: wrong
//                   rather than useful when old.
//   /api/transcripts/search/ and ?search= lists: one entry per keystroke,
//                   useless offline.
const API_NO_CACHE_RE = /^\/api\/(session|playback|update_playback_state|auth|friends|shared-sessions)\/|^\/api\/transcripts\/search\/|^\/api\/playlists\/\d+\/(shares|friends)\//;

// Navigations Django answers itself: its own pages (/admin/, password change
// under /accounts/) and file downloads. Never answer them with the SPA shell.
const DJANGO_PAGE_RE = /^\/(admin|accounts)\/|^\/track\/\d+\/(download|transcript\/export)\/?$|^\/ebook\/\d+\/download\/?$/;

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
        if (path === SESSION_PATH) return 'session';
        if (BOOK_RE.test(path)) return 'book';
        if (API_NO_CACHE_RE.test(path) || url.searchParams.get('search')) return null;
        return 'api';
    }
    if (request.mode === 'navigate') {
        return DJANGO_PAGE_RE.test(path) ? null : 'navigate';
    }
    // Content-hashed bundles and fonts: a changed file gets a new name.
    if (path.startsWith('/static/assets/')) return 'asset';
    // Django admin's own CSS/JS (admin pages are controlled clients too):
    // never served from a cache that a Django upgrade wouldn't invalidate.
    if (path.startsWith('/static/admin/')) return null;
    // Unhashed files (logo, manifest) can change in a backend-only deploy.
    if (path.startsWith('/static/') || path === '/manifest.webmanifest') return 'static';
    return null;
}

const TIMED_OUT = { timedOut: true };

// Settle like `promise`, or resolve with TIMED_OUT after `ms` if it hasn't
// settled by then (the promise itself keeps running).
function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
        const timer = setTimeout(function () { resolve(TIMED_OUT); }, ms);
        promise.then(
            function (value) { clearTimeout(timer); resolve(value); },
            function (err) { clearTimeout(timer); reject(err); }
        );
    });
}

// Network-first with a deadline. `network` is the in-flight fetch; `fallback`
// returns the cached copy (or undefined). The network answer wins if it comes
// within NETWORK_TIMEOUT_MS; a network error, a gateway error, or a timeout with something
// cached, uses the fallback. With nothing cached it keeps waiting for the
// network, and a network error becomes Response.error() so callers see a
// network failure (not an HTTP status) and treat it as offline.
async function networkFirst(network, fallback) {
    let result;
    try {
        result = await withTimeout(network, NETWORK_TIMEOUT_MS);
    } catch (e) {
        return (await fallback()) || Response.error();
    }
    if (result !== TIMED_OUT) {
        // 502-504: nginx is up but the app behind it isn't (a restart).
        const down = result.status >= 502 && result.status <= 504;
        return (down && (await fallback())) || result;
    }
    const cached = await fallback();
    if (cached) return cached;
    try {
        return await network;
    } catch (e) {
        return (await fallback()) || Response.error();
    }
}

// A saved record that can't be the track's audio: the login page or SPA shell
// stored by a download made after the session ended, or an empty body. Same
// content-type rule as isNonAudioContentType in src/offline/store.ts.
function isPlayableRecord(record) {
    if (!record || !record.blob || !record.blob.size) return false;
    const type = record.contentType || record.blob.type || '';
    return !/^\s*text\/|html|json|xml/i.test(type);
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
        // The font picked on the Appearance page was cached when it was first
        // used: take it along, since an open page won't ask for it again.
        const shell = await caches.open(SHELL_CACHE);
        await Promise.all(keys.filter(function (key) {
            return key.startsWith('ll-shell-') && key !== SHELL_CACHE;
        }).map(async function (key) {
            const old = await caches.open(key);
            const fonts = (await old.keys()).filter(function (r) { return /\/static\/assets\/[^/]+\.woff2$/.test(r.url); });
            await Promise.all(fonts.map(async function (r) {
                if (!(await shell.match(r))) await shell.put(r, await old.match(r));
            }));
        }).map(function (p) { return p.catch(function () { /* ignore */ }); }));
        await Promise.all(keys.map(function (key) {
            if (key !== SHELL_CACHE && key !== MEDIA_CACHE && key !== API_CACHE && key !== BOOK_CACHE) {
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

// Whether the signed-in user has access to a saved track, as far as the app
// knew when it last asked the server (checkAccess in src/offline/store.ts).
async function mayPlaySaved(trackId) {
    const [track, viewer] = await Promise.all([
        self.OfflineDB.getTrack(trackId),
        self.OfflineDB.getSync('viewer'),
    ]);
    return !!(track && track.users && viewer && viewer.userId) &&
        track.users.some(function (id) { return String(id) === viewer.userId; });
}

// Saved tracks come from IndexedDB. Everything else goes to the network as
// is and is never cached: audio files are large, the <audio> element fetches
// them with its own Range requests (which the Cache API can't store as 206s),
// and Django checks access on every request before nginx streams the file.
async function handleAudio(request) {
    // A download (src/offline/store.ts) wants the server's copy.
    if (request.cache === 'reload') return fetch(request);
    try {
        const url = new URL(request.url);
        const key = url.origin + url.pathname;
        const allowed = await mayPlaySaved(Number(url.pathname.split('/')[2]));
        const record = allowed && await self.OfflineDB.getAudio(key);
        // Without access the server gets to say no. A bad record falls through to the network, so the track still
        // plays online (the user can re-save it from the Downloads page).
        if (isPlayableRecord(record)) {
            return buildAudioResponse(request, record);
        }
    } catch (e) {
        // Fall through to the network on any lookup error.
    }
    return fetch(request);
}

// Cache-first: serve from `cacheName`, else fetch and store successful
// responses. Used for artwork (so saved tracks show their icon offline) and
// for the content-hashed bundles under /static/assets/, which never change
// under the same name.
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
// library, playlists and transcripts show while offline or on a connection
// too slow to answer in time. The fetch keeps running after a timeout
// (`waitUntil` keeps the worker alive for it) and still refreshes the cache.
async function handleApi(request, waitUntil) {
    const cache = await caches.open(API_CACHE);
    const network = fetch(request).then(function (response) {
        if (response.ok) {
            return cache.put(request, response.clone()).catch(function () { /* ignore */ })
                .then(function () { return response; });
        }
        if (response.status === 401 || response.status === 404) {
            cache.delete(request);
        }
        return response;
    });
    waitUntil(network.catch(function () { /* handled below */ }));
    return networkFirst(network, function () { return cache.match(request); });
}

// Books are only served from here, never stored: what is saved is up to the
// app (src/offline/book.ts). The pages, pictures and fonts of a book never
// change, so a saved copy comes first; which sentence is read when does. The
// reader's notes are never saved here: those come from the server or not at
// all, and the app keeps a copy of its own (src/reader/notes.ts).
async function handleBook(request) {
    // The app wants the server's answer.
    if (request.cache === 'reload') return fetch(request);
    const cache = await caches.open(BOOK_CACHE);
    const path = new URL(request.url).pathname;
    if (path.startsWith('/api/ebooks/')) return (await cache.match(request)) || fetch(request);
    return networkFirst(fetch(request), async function () {
        const saved = await cache.match(request);
        const track = path.match(/^\/api\/tracks\/(\d+)\//);
        if (saved || !track) return saved;
        // A track played on its own: from the saved book it is in.
        for (const key of await cache.keys()) {
            if (!key.url.endsWith('/ebook/sync/')) continue;
            const response = await cache.match(key);
            const tracks = (await response.clone().json()).tracks;
            if (tracks.some(function (t) { return t.track_id === Number(track[1]); })) return response;
        }
    });
}

// Network-first for page navigations, falling back to the cached SPA shell,
// which routes client-side (so every SPA route opens offline, and opens on a
// connection that passes no traffic instead of staying blank).
async function handleNavigation(request) {
    const response = await networkFirst(fetch(request), async function () {
        const cache = await caches.open(SHELL_CACHE);
        return cache.match(SHELL_URL);
    });
    if (response.type !== 'error') return response;
    return new Response('You are offline.', {
        status: 503,
        headers: { 'Content-Type': 'text/plain' },
    });
}

// Unhashed static files (logo, manifest): network-first so a backend-only
// deploy's changes show up, with the precached copy for offline use.
async function handleStatic(request, waitUntil) {
    const cache = await caches.open(SHELL_CACHE);
    const network = fetch(request).then(function (response) {
        if (response.ok) {
            return cache.put(request, response.clone()).catch(function () { /* ignore */ })
                .then(function () { return response; });
        }
        return response;
    });
    waitUntil(network.catch(function () { /* handled below */ }));
    return networkFirst(network, function () { return cache.match(request); });
}

// The session probe: never cached, but given a deadline (see
// SESSION_TIMEOUT_MS). A late answer is dropped; its Set-Cookie still applies.
async function handleSession(request) {
    const result = await withTimeout(fetch(request), SESSION_TIMEOUT_MS).catch(function () {
        return Response.error();
    });
    return result === TIMED_OUT ? Response.error() : result;
}

self.addEventListener('fetch', function (event) {
    const request = event.request;
    const url = new URL(request.url);

    // Logging in or out switches whose data the API returns: drop the cached
    // responses (the request itself still goes to the network untouched).
    if (request.method === 'POST' && url.origin === self.location.origin &&
        /^\/api\/auth\/(login|logout|register)\/$/.test(url.pathname)) {
        event.waitUntil(Promise.all([caches.delete(API_CACHE), caches.delete(BOOK_CACHE)]));
        return;
    }

    const waitUntil = function (promise) { event.waitUntil(promise); };
    switch (routeRequest(request, url, self.location.origin)) {
        case 'audio': event.respondWith(handleAudio(request)); break;
        case 'media': event.respondWith(cacheFirst(request, MEDIA_CACHE)); break;
        case 'api': event.respondWith(handleApi(request, waitUntil)); break;
        case 'book': event.respondWith(handleBook(request)); break;
        case 'session': event.respondWith(handleSession(request)); break;
        case 'navigate': event.respondWith(handleNavigation(request)); break;
        case 'asset': event.respondWith(cacheFirst(request, SHELL_CACHE)); break;
        case 'static': event.respondWith(handleStatic(request, waitUntil)); break;
        default: break; // network, untouched
    }
});
