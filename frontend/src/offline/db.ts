// IndexedDB helper for offline tracks and locally-captured playback state.
// TypeScript port of the old static/js/offline-db.js. The schema (DB name,
// version, stores, keys) must stay identical: downloads saved by the old
// frontend keep working, and the service worker (public/sw-offline-db.js)
// reads the same database.
//
// Stores:
//   tracks  lightweight metadata per saved track, keyed by track id
//   audio   the audio Blob per saved track, keyed by keyFor(stream_url)
//   sync    playback state captured locally: 'playbackState' (current
//           track state) and 'podcast:<trackId>' (per-podcast positions);
//           also 'viewer', who is signed in, for the service worker

import type { PlaylistRef, TrackType } from '../api/types';

const DB_NAME = 'listenerlibrary-offline';
const DB_VERSION = 2;

/** Metadata stored for a downloaded track. */
export interface OfflineTrack {
  id: number;
  name: string;
  artist: string | null;
  icon_url: string | null;
  stream_url: string;
  type: TrackType;
  duration: number;
  /** keyFor(stream_url) of the audio record. */
  key: string;
  size?: number;
  savedAt?: number;
  /** Ids of the users known to have access to the track; not set until the server was asked. */
  users?: number[];
  [extra: string]: unknown;
}

export interface OfflineAudio {
  key: string;
  blob: Blob;
  contentType: string;
}

export interface SyncTrackInfo {
  id: number;
  name: string;
  artist: string | null;
  icon_url: string | null;
  stream_url: string;
  type: TrackType;
  duration: number;
}

export interface PlaybackSyncRecord {
  key: 'playbackState';
  userId: string;
  recordedAt: number;
  synced: boolean;
  position: number;
  shuffle: boolean;
  playlist: PlaylistRef | null;
  track: SyncTrackInfo;
  isPlaying?: boolean;
  /** See Capture in player/sync.ts. */
  waiting?: number;
}

export interface PodcastSyncRecord {
  key: `podcast:${number}`;
  userId: string;
  trackId: number;
  position: number;
  recordedAt: number;
  synced: boolean;
  /** From "mark as played/unplayed" rather than listening. */
  markOnly?: boolean;
}

export type SyncRecord = PlaybackSyncRecord | PodcastSyncRecord;

let dbPromise: Promise<IDBDatabase> | null = null;

// One shared connection per context. Opening a connection per call leaked
// connections (playback state is saved every second) and eventually stalled
// opens in the service worker, and with them the audio requests it serves.
export function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('tracks')) db.createObjectStore('tracks', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('audio')) db.createObjectStore('audio', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('sync')) db.createObjectStore('sync', { keyPath: 'key' });
    };
    req.onsuccess = () => {
      const db = req.result;
      // Step aside for a newer DB_VERSION opened elsewhere (e.g. an updated
      // service worker) instead of blocking its upgrade.
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

async function reading(name: string): Promise<IDBObjectStore> {
  return (await openDB()).transaction(name, 'readonly').objectStore(name);
}

function promisify<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Write to `names`, done once it is on disk: when storage is full, the
 * requests of a transaction succeed and its commit then fails.
 */
async function write(names: string[], change: (tx: IDBTransaction) => void): Promise<void> {
  const tx = (await openDB()).transaction(names, 'readwrite');
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new DOMException('The write was aborted.', 'AbortError'));
    change(tx);
  });
}

/** Normalize a stream URL (absolute or relative) to origin + pathname. */
export function keyFor(streamUrl: string): string {
  try {
    const url = new URL(streamUrl, self.location.origin);
    return url.origin + url.pathname;
  } catch {
    return streamUrl;
  }
}

export async function putTrack(track: OfflineTrack): Promise<void> {
  await write(['tracks'], (tx) => tx.objectStore('tracks').put(track));
}

export async function getTrack(id: number): Promise<OfflineTrack | undefined> {
  return promisify((await reading('tracks')).get(id));
}

export async function getTracks(): Promise<OfflineTrack[]> {
  return (await promisify((await reading('tracks')).getAll())) || [];
}

/**
 * Go over all saved tracks in one transaction. `change` returns the track to
 * store, null to delete it with its audio, or undefined to leave it.
 */
export async function changeTracks(change: (track: OfflineTrack) => OfflineTrack | null | undefined): Promise<void> {
  await write(['tracks', 'audio'], (tx) => {
    const store = tx.objectStore('tracks');
    const all = store.getAll() as IDBRequest<OfflineTrack[]>;
    all.onsuccess = () => {
      for (const track of all.result) {
        const next = change(track);
        if (next) store.put(next);
        else if (next === null) {
          store.delete(track.id);
          tx.objectStore('audio').delete(track.key);
        }
      }
    };
  });
}

/** Whose downloads the service worker may play. `synced` keeps the record out of the replay. */
export async function setViewer(userId: number | null): Promise<void> {
  await write(['sync'], (tx) =>
    tx.objectStore('sync').put({ key: 'viewer', userId: userId === null ? null : String(userId), synced: true }),
  );
}

export async function putAudio(key: string, blob: Blob, contentType: string): Promise<void> {
  await write(['audio'], (tx) => tx.objectStore('audio').put({ key, blob, contentType }));
}

export async function getAudio(key: string): Promise<OfflineAudio | undefined> {
  return promisify((await reading('audio')).get(key));
}

export async function deleteTrack(id: number, key?: string): Promise<void> {
  await write(['tracks', 'audio'], (tx) => {
    tx.objectStore('tracks').delete(id);
    if (key) tx.objectStore('audio').delete(key);
  });
}

export async function putSync(record: SyncRecord): Promise<void> {
  await write(['sync'], (tx) => tx.objectStore('sync').put(record));
}

export async function getSync(key: string): Promise<SyncRecord | undefined> {
  return promisify((await reading('sync')).get(key));
}

export async function getAllSync(): Promise<SyncRecord[]> {
  return (await promisify((await reading('sync')).getAll())) || [];
}

/**
 * Flip a sync record to synced, but only if it is still the capture that
 * was replayed (a newer unsynced write must keep its flag).
 */
export async function markSynced(key: string, recordedAt: number): Promise<boolean> {
  const record = await getSync(key);
  if (record && record.recordedAt === recordedAt && !record.synced) {
    record.synced = true;
    await putSync(record);
    return true;
  }
  return false;
}
