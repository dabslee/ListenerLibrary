/*
 * offline-db.js
 * Shared IndexedDB helper for offline track support.
 *
 * Loaded both in the page (via <script>) and inside the service worker
 * (via importScripts). It attaches an `OfflineDB` object to the global
 * scope (`window` in the page, `self` in the worker).
 *
 * Three object stores are used:
 *   - "tracks": lightweight metadata for each saved track, keyed by track id.
 *   - "audio":  the audio Blob for each saved track, keyed by a normalized
 *               stream-URL path so the service worker can look it up quickly.
 *   - "sync":   playback state captured locally (possibly while offline),
 *               pending or already replayed to the server. Keys are
 *               'playbackState' (the current-track state) and
 *               'podcast:<trackId>' (per-podcast listening positions).
 */
(function (global) {
    'use strict';

    const DB_NAME = 'listenerlibrary-offline';
    const DB_VERSION = 2;

    // One shared connection per context (page or service worker). Opening a
    // fresh connection per call leaked thousands of never-closed connections
    // over a listening session (playback state is saved every second), which
    // eventually made opens in the service worker stall -- and with them the
    // audio stream requests it intercepts.
    let dbPromise = null;

    function openDB() {
        if (dbPromise) return dbPromise;
        dbPromise = new Promise(function (resolve, reject) {
            const request = indexedDB.open(DB_NAME, DB_VERSION);
            request.onupgradeneeded = function (event) {
                const db = event.target.result;
                if (!db.objectStoreNames.contains('tracks')) {
                    db.createObjectStore('tracks', { keyPath: 'id' });
                }
                if (!db.objectStoreNames.contains('audio')) {
                    db.createObjectStore('audio', { keyPath: 'key' });
                }
                if (!db.objectStoreNames.contains('sync')) {
                    db.createObjectStore('sync', { keyPath: 'key' });
                }
            };
            request.onsuccess = function () {
                const db = request.result;
                // Step aside for a newer DB_VERSION opened elsewhere (e.g. an
                // updated service worker) instead of blocking its upgrade.
                db.onversionchange = function () {
                    db.close();
                    dbPromise = null;
                };
                db.onclose = function () { dbPromise = null; };
                resolve(db);
            };
            request.onerror = function () {
                dbPromise = null;
                reject(request.error);
            };
        });
        return dbPromise;
    }

    // Start a transaction on the shared connection, reopening once if it was
    // closed underneath us.
    async function transaction(storeNames, mode) {
        let db = await openDB();
        try {
            return db.transaction(storeNames, mode);
        } catch (e) {
            dbPromise = null;
            db = await openDB();
            return db.transaction(storeNames, mode);
        }
    }

    function promisifyRequest(request) {
        return new Promise(function (resolve, reject) {
            request.onsuccess = function () { resolve(request.result); };
            request.onerror = function () { reject(request.error); };
        });
    }

    // Normalize a stream URL (absolute or relative) to origin + pathname so the
    // same track resolves to the same cache key everywhere.
    function keyFor(streamUrl) {
        try {
            const url = new URL(streamUrl, global.location.origin);
            return url.origin + url.pathname;
        } catch (e) {
            return streamUrl;
        }
    }

    async function putTrack(track) {
        const store = (await transaction('tracks', 'readwrite')).objectStore('tracks');
        return promisifyRequest(store.put(track));
    }

    async function getTrack(id) {
        const store = (await transaction('tracks', 'readonly')).objectStore('tracks');
        return promisifyRequest(store.get(id));
    }

    async function getTracks() {
        const store = (await transaction('tracks', 'readonly')).objectStore('tracks');
        const result = await promisifyRequest(store.getAll());
        return result || [];
    }

    async function putAudio(key, blob, contentType) {
        const store = (await transaction('audio', 'readwrite')).objectStore('audio');
        return promisifyRequest(store.put({ key: key, blob: blob, contentType: contentType }));
    }

    async function getAudio(key) {
        const store = (await transaction('audio', 'readonly')).objectStore('audio');
        return promisifyRequest(store.get(key));
    }

    async function deleteTrack(id, key) {
        const tx = await transaction(['tracks', 'audio'], 'readwrite');
        await new Promise(function (resolve, reject) {
            tx.objectStore('tracks').delete(id);
            if (key) {
                tx.objectStore('audio').delete(key);
            }
            tx.oncomplete = function () { resolve(); };
            tx.onerror = function () { reject(tx.error); };
        });
    }

    async function putSync(record) {
        const store = (await transaction('sync', 'readwrite')).objectStore('sync');
        return promisifyRequest(store.put(record));
    }

    async function getSync(key) {
        const store = (await transaction('sync', 'readonly')).objectStore('sync');
        return promisifyRequest(store.get(key));
    }

    async function getAllSync() {
        const store = (await transaction('sync', 'readonly')).objectStore('sync');
        const result = await promisifyRequest(store.getAll());
        return result || [];
    }

    // Flip a sync record to synced:true, but only if it's still the same
    // capture we replayed (a newer unsynced write must keep its flag).
    async function markSynced(key, recordedAt) {
        const record = await getSync(key);
        if (record && record.recordedAt === recordedAt && !record.synced) {
            record.synced = true;
            await putSync(record);
            return true;
        }
        return false;
    }

    global.OfflineDB = {
        openDB: openDB,
        keyFor: keyFor,
        putTrack: putTrack,
        getTrack: getTrack,
        getTracks: getTracks,
        putAudio: putAudio,
        getAudio: getAudio,
        deleteTrack: deleteTrack,
        putSync: putSync,
        getSync: getSync,
        getAllSync: getAllSync,
        markSynced: markSynced,
    };
})(self);
