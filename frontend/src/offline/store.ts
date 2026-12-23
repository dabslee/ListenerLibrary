// Download manager for offline tracks (port of the old static/js/offline.js,
// minus the DOM rendering, which now lives in React components).
//
// - Streams downloads so progress can be shown on track icons, in menus, on
//   the playlist button, in the warning banner and on the Downloads page.
//   Progress is broadcast to other open tabs via BroadcastChannel and their
//   downloads are mirrored here.
// - Stores each saved track as metadata (`tracks` store) plus the audio Blob
//   (`audio` store, keyed by keyFor(stream_url)) so the service worker can
//   serve /track/<id>/stream/ from IndexedDB.
// - Holds an immutable snapshot (saved tracks + in-flight progress + playlist
//   save runs) that React reads with useSyncExternalStore.
//
// - The saved copies belong to the browser, but each user only sees and plays
//   the ones they have access to (`users` on the track). The server is asked
//   whenever it can be reached; offline, its last answer holds.
//
// createOfflineStore() takes its dependencies so tests can drive it with
// fakes; src/offline/index.ts creates the app-wide instance.

import { toTrackType } from '../lib/media';
import type { TrackType } from '../api/types';
import type { OfflineTrack } from './db';

/** Must match MEDIA_CACHE in public/sw.js. */
export const MEDIA_CACHE_NAME = 'll-media';
/** Must match BOOK_CACHE in public/sw.js. */
export const BOOK_CACHE_NAME = 'll-books';
/** BroadcastChannel shared by every open tab (same name as the old frontend). */
export const CHANNEL_NAME = 'll-offline';

/** Remote progress entries that stop updating for this long are dropped (their tab was closed). */
const REMOTE_STALE_MS = 15000;
const REMOTE_PRUNE_INTERVAL_MS = 5000;
/** Minimum gap between progress UI updates/broadcasts for one download. */
const PROGRESS_THROTTLE_MS = 150;

/** A track whose length changed by more than this (in seconds) got new audio. */
const REPLACED_S = 2;

/** The fields a download needs; what gets stored as track metadata. */
export interface DownloadTrack {
  id: number;
  name: string;
  artist: string | null;
  icon_url: string | null;
  stream_url: string;
  type: TrackType;
  duration: number;
}

export interface ProgressEntry {
  track: DownloadTrack;
  loaded: number;
  total: number;
  /** 0..1 when the size is known; null otherwise. */
  fraction: number | null;
  /** Running in this tab (vs. mirrored from another tab). */
  local: boolean;
  updatedAt: number;
}

/** A whole-playlist save running in this tab. */
export interface PlaylistRun {
  /** Tracks this run downloads (the playlist's tracks not yet saved when it started). */
  trackIds: readonly number[];
  done: number;
  total: number;
  currentId: number | null;
}

export interface OfflineSnapshot {
  /** False until the saved-track list has been read from IndexedDB once. */
  loaded: boolean;
  /** Saved tracks' metadata (no particular order). */
  tracks: readonly OfflineTrack[];
  savedIds: ReadonlySet<number>;
  progress: ReadonlyMap<number, ProgressEntry>;
  runs: readonly PlaylistRun[];
}

/** Messages exchanged between tabs on the BroadcastChannel (same shape as the old frontend). */
export type ChannelMessage =
  | { type: 'progress'; track: DownloadTrack; loaded: number; total: number; fraction: number | null }
  | { type: 'end'; id: number | null; changed: boolean };

export interface ChannelLike {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
}

export interface OfflineDBLike {
  keyFor(streamUrl: string): string;
  getTracks(): Promise<OfflineTrack[]>;
  getTrack(id: number): Promise<OfflineTrack | undefined>;
  putTrack(track: OfflineTrack): Promise<void>;
  changeTracks(change: (track: OfflineTrack) => OfflineTrack | null | undefined): Promise<void>;
  setViewer(userId: number | null): Promise<void>;
  putAudio(key: string, blob: Blob, contentType: string): Promise<void>;
  deleteTrack(id: number, key?: string): Promise<void>;
}

export interface StoreDeps {
  db: OfflineDBLike;
  fetch: typeof fetch;
  channel: ChannelLike | null;
  /** Best-effort: cache a track's artwork for offline display. */
  cacheIcon(url: string): Promise<void>;
  /** Which of these tracks the signed-in user may play, says the server. */
  getAccess(ids: number[]): Promise<{ user_id: number; track_ids: number[] }>;
  now(): number;
}

export interface PlaylistSaveResult {
  /** Tracks that needed downloading when the run started. */
  attempted: number;
  failed: number;
}

export interface OfflineStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): OfflineSnapshot;
  /** Who is signed in (null: nobody). Until this is called, nothing is listed. */
  setViewer(userId: number | null): void;
  /** Ask the server again which of the saved tracks the user has access to. */
  checkAccess(): Promise<void>;
  /** Re-read the saved-track list from IndexedDB (resolves with what was read, whoever has access to it). */
  refreshSaved(): Promise<OfflineTrack[]>;
  /**
   * Download one track into IndexedDB. Silent (callers toast). 'busy' when
   * it is already downloading here or in another tab.
   */
  saveTrack(track: DownloadTrack): Promise<'saved' | 'failed' | 'busy'>;
  /** Bring what saved tracks say about themselves (name, type, icon...) up to date, and replaced audio. */
  updateSaved(current: readonly DownloadTrack[]): Promise<void>;
  /** Delete one saved track. Throws on IndexedDB errors. */
  removeTrack(id: number): Promise<void>;
  /**
   * Download every not-yet-saved, not-in-flight track, one at a time. null
   * when there was nothing to download.
   */
  savePlaylist(tracks: DownloadTrack[]): Promise<PlaylistSaveResult | null>;
  /** Delete every saved track of the list (keeps going past individual errors). */
  removePlaylist(ids: number[]): Promise<void>;
  /** Downloads or playlist runs active in this tab (closing it would cancel them). */
  hasActiveLocalWork(): boolean;
  /** Stop listening to the channel and timers (tests). */
  dispose(): void;
}

/** Keep only the fields a download needs, normalized like the old normalizeTrack. */
export function toDownloadTrack(t: {
  id: number | string;
  name?: string | null;
  artist?: string | null;
  icon_url?: string | null;
  stream_url: string;
  type?: TrackType | string | null;
  duration?: number | string | null;
}): DownloadTrack {
  return {
    id: typeof t.id === 'number' ? t.id : parseInt(t.id, 10),
    name: t.name || '',
    artist: t.artist || null,
    icon_url: t.icon_url || null,
    stream_url: t.stream_url,
    type: toTrackType(t.type),
    duration: Number(t.duration) || 0,
  };
}

/** "45%" for a known fraction, "…" while the size is unknown. */
export function percentText(fraction: number | null): string {
  return fraction == null ? '…' : `${Math.round(fraction * 100)}%`;
}

/**
 * Text of the "don't close this tab" banner, or null when nothing is
 * downloading in this tab.
 */
export function downloadWarningText(snap: OfflineSnapshot): string | null {
  let localCount = 0;
  snap.progress.forEach((e) => {
    if (e.local) localCount++;
  });
  if (localCount === 0 && snap.runs.length === 0) return null;
  let what: string;
  if (snap.runs.length === 1) {
    const run = snap.runs[0];
    what = `Saving playlist (${Math.min(run.done + 1, run.total)}/${run.total})`;
  } else if (snap.runs.length > 1) {
    what = `Saving ${snap.runs.length} playlists`;
  } else {
    what = `Saving ${localCount} track${localCount === 1 ? '' : 's'}`;
  }
  // SPA navigation no longer cancels downloads (they run in the app, not the
  // page), but closing or reloading the tab still does.
  return `${what} — keep this tab open. Closing or reloading it will cancel the download.`;
}

export interface PlaylistSummary {
  total: number;
  savedCount: number;
  downloadingCount: number;
  fraction: number | null;
  allSaved: boolean;
  /** This playlist's save run in this tab, if one is active. */
  run: PlaylistRun | null;
  /** Progress of the run's current track (0..1, null when unknown). */
  runCurrentFraction: number | null;
}

/** Offline status of a list of tracks (the playlist page's button). */
export function summarizePlaylist(snap: OfflineSnapshot, ids: readonly number[]): PlaylistSummary {
  const idSet = new Set(ids);
  let savedCount = 0;
  let downloadingCount = 0;
  let knownSum = 0;
  let knownCount = 0;
  for (const id of idSet) {
    if (snap.savedIds.has(id)) savedCount++;
    const entry = snap.progress.get(id);
    if (entry) {
      downloadingCount++;
      if (entry.fraction != null) {
        knownSum += entry.fraction;
        knownCount++;
      }
    }
  }
  const run = snap.runs.find((r) => r.trackIds.some((id) => idSet.has(id))) ?? null;
  const current = run && run.currentId != null ? snap.progress.get(run.currentId) : undefined;
  const runCurrentFraction = current ? current.fraction : null;

  let fraction: number | null = null;
  if (run && run.total > 0) {
    // Whole-run progress: finished tracks plus the current one's share.
    fraction = Math.min((run.done + (runCurrentFraction ?? 0)) / run.total, 1);
  } else if (knownCount > 0) {
    // Individual downloads (this or another tab): mean of the known fractions.
    fraction = knownSum / knownCount;
  }
  return {
    total: idSet.size,
    savedCount,
    downloadingCount,
    fraction,
    allSaved: idSet.size > 0 && savedCount === idSet.size,
    run,
    runCurrentFraction,
  };
}

/**
 * Content types that can't be a track's audio: a page (the login page, or
 * the SPA shell it is served as), an API error, plain text. Same rule as
 * isPlayableRecord in public/sw.js. Anything else is accepted, since Django
 * guesses the type from the file name and may answer application/octet-stream
 * or video/* for audio files.
 */
export function isNonAudioContentType(contentType: string): boolean {
  return /^\s*text\/|html|json|xml/i.test(contentType);
}

// ---- Streaming fetch with progress -------------------------------------------
async function fetchWithProgress(
  fetchFn: typeof fetch,
  url: string,
  signal: AbortSignal,
  onProgress: (loaded: number, total: number) => void,
): Promise<{ blob: Blob; contentType: string }> {
  // 'reload' also tells the service worker (handleAudio) not to answer with
  // the copy saved earlier, which this download is to replace.
  const response = await fetchFn(url, { credentials: 'same-origin', cache: 'reload', signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const contentType = response.headers.get('Content-Type') || 'application/octet-stream';
  // A lost session turns the stream URL into a redirect to /login/, which
  // fetch follows to a 200 HTML page. Storing that would make the service
  // worker answer the track with HTML from then on, online too.
  if (response.redirected || isNonAudioContentType(contentType)) {
    void response.body?.cancel().catch(() => {});
    throw new Error(`Not audio: ${response.redirected ? 'redirected to ' + response.url : contentType}`);
  }
  const total = parseInt(response.headers.get('Content-Length') || '0', 10) || 0;

  if (!response.body || typeof response.body.getReader !== 'function') {
    const blob = await response.blob();
    onProgress(blob.size, blob.size);
    return { blob, contentType };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let loaded = 0;
  for (;;) {
    const step = await reader.read();
    if (step.done) break;
    chunks.push(step.value);
    loaded += step.value.byteLength;
    onProgress(loaded, total);
  }
  return { blob: new Blob(chunks, { type: contentType }), contentType };
}

export function createOfflineStore(deps: StoreDeps): OfflineStore {
  const { db, channel } = deps;
  const listeners = new Set<() => void>();
  // Mutable working state; every change publishes a fresh snapshot object.
  let tracks: OfflineTrack[] = [];
  let loaded = false;
  let viewer: number | null | undefined;
  /** Questions to the server under way. */
  let checks = 0;
  /** Downloads in this tab; they stop when someone else signs in. */
  const downloads = new Set<AbortController>();
  const progress = new Map<number, ProgressEntry>();
  let runs: PlaylistRun[] = [];
  let snapshot: OfflineSnapshot = buildSnapshot();
  let loadStarted = false;
  let refreshSeq = 0;
  let pruneTimer: ReturnType<typeof setInterval> | null = null;

  /** Those the signed-in user has access to. */
  function visible(list: OfflineTrack[]): OfflineTrack[] {
    return list.filter((t) => viewer != null && t.users?.includes(viewer));
  }

  function buildSnapshot(): OfflineSnapshot {
    const mine = visible(tracks);
    return {
      // Not before it is known whose the tracks saved by an older version are.
      loaded: loaded && viewer !== undefined && !(checks > 0 && tracks.some((t) => !t.users)),
      tracks: mine,
      savedIds: new Set(mine.map((t) => t.id)),
      progress: new Map(progress),
      runs: runs.map((r) => ({ ...r })),
    };
  }

  function notify() {
    snapshot = buildSnapshot();
    listeners.forEach((fn) => fn());
  }

  function broadcast(msg: ChannelMessage) {
    if (!channel) return;
    try {
      channel.postMessage(msg);
    } catch {
      /* ignore */
    }
  }

  /** Re-read and publish the saved list; resolves with what was read. */
  async function refreshSaved(): Promise<OfflineTrack[]> {
    loadStarted = true;
    // Ignore results of a read that a later one has overtaken.
    const seq = ++refreshSeq;
    let list: OfflineTrack[];
    try {
      list = await db.getTracks();
    } catch (err) {
      console.error('Failed to read offline tracks:', err);
      list = [];
    }
    if (seq === refreshSeq) {
      tracks = list;
      loaded = true;
      notify();
    }
    return list;
  }

  function setViewer(userId: number | null) {
    if (userId === viewer) return;
    viewer = userId;
    db.setViewer(userId).catch(() => {});
    downloads.forEach((d) => d.abort());
    progress.forEach((entry, id) => {
      if (!entry.local) progress.delete(id);
    });
    notify();
    void checkAccess();
  }

  async function checkAccess(): Promise<void> {
    const user = viewer;
    if (user == null) return;
    checks++;
    try {
      const asked = new Set((await db.getTracks()).map((t) => t.id));
      if (!asked.size) return;
      const answer = await deps.getAccess([...asked]);
      // Another tab may have signed someone else in.
      if (answer.user_id !== user || viewer !== user) return;
      const allowed = new Set(answer.track_ids);
      let changed = false;
      await db.changeTracks((t) => {
        const had = !!t.users?.includes(user);
        const has = allowed.has(t.id);
        if (!asked.has(t.id) || (t.users && had === has)) return undefined;
        changed = true;
        const others = (t.users ?? []).filter((id) => id !== user);
        // Nobody here can see or remove it anymore.
        if (had && !others.length) return null;
        return { ...t, users: has ? [...others, user] : others };
      });
      if (changed) broadcast({ type: 'end', id: null, changed: true });
    } catch {
      /* offline: the last answer holds */
    } finally {
      checks--;
      await refreshSaved();
    }
  }

  function setProgress(track: DownloadTrack, loadedBytes: number, total: number) {
    const fraction = total > 0 ? Math.min(loadedBytes / total, 1) : null;
    progress.set(track.id, { track, loaded: loadedBytes, total, fraction, local: true, updatedAt: deps.now() });
    notify();
    broadcast({ type: 'progress', track, loaded: loadedBytes, total, fraction });
  }

  function endProgress(id: number, changed: boolean) {
    progress.delete(id);
    notify();
    broadcast({ type: 'end', id, changed });
  }

  function pruneStaleRemote() {
    const now = deps.now();
    let changed = false;
    progress.forEach((entry, id) => {
      if (!entry.local && now - entry.updatedAt > REMOTE_STALE_MS) {
        progress.delete(id);
        changed = true;
      }
    });
    if (changed) notify();
    stopPruneTimerIfIdle();
  }

  function stopPruneTimerIfIdle() {
    if (!pruneTimer) return;
    for (const entry of progress.values()) if (!entry.local) return;
    clearInterval(pruneTimer);
    pruneTimer = null;
  }

  if (channel) {
    channel.onmessage = (event: MessageEvent) => {
      const msg = (event.data || {}) as Partial<ChannelMessage>;
      if (msg.type === 'progress' && msg.track && msg.track.id != null) {
        const existing = progress.get(msg.track.id);
        if (existing && existing.local) return; // ours takes precedence
        progress.set(msg.track.id, {
          track: msg.track,
          loaded: msg.loaded ?? 0,
          total: msg.total ?? 0,
          fraction: msg.fraction ?? null,
          local: false,
          updatedAt: deps.now(),
        });
        notify();
        if (!pruneTimer) pruneTimer = setInterval(pruneStaleRemote, REMOTE_PRUNE_INTERVAL_MS);
      } else if (msg.type === 'end') {
        if (msg.id != null) {
          const entry = progress.get(msg.id);
          if (entry && !entry.local) {
            progress.delete(msg.id);
            notify();
            stopPruneTimerIfIdle();
          }
        }
        if (msg.changed) void refreshSaved();
      }
    };
  }

  async function saveTrack(track: DownloadTrack): Promise<'saved' | 'failed' | 'busy'> {
    const id = track.id;
    const user = viewer;
    if (user == null) return 'failed';
    if (progress.has(id)) return 'busy';
    const download = new AbortController();
    downloads.add(download);
    const key = db.keyFor(track.stream_url);
    setProgress(track, 0, 0);
    let success = false;
    try {
      let lastEmit = 0;
      const result = await fetchWithProgress(deps.fetch, track.stream_url, download.signal, (loadedBytes, total) => {
        const now = deps.now();
        // Throttle UI updates; the final chunk of a known-size download always
        // gets through. (Unknown sizes are throttled too: the old code let
        // every chunk through when Content-Length was missing.)
        if ((total === 0 || loadedBytes < total) && now - lastEmit < PROGRESS_THROTTLE_MS) return;
        lastEmit = now;
        setProgress(track, loadedBytes, total);
      });

      if (!result.blob.size) throw new Error('Empty response');
      download.signal.throwIfAborted();
      await db.putAudio(key, result.blob, result.contentType);
      const others = ((await db.getTrack(id))?.users ?? []).filter((u) => u !== user);
      await db.putTrack({ ...track, size: result.blob.size, key, savedAt: deps.now(), users: [...others, user] });

      // Best-effort cache of the track artwork for offline display.
      if (track.icon_url) {
        try {
          await deps.cacheIcon(track.icon_url);
        } catch {
          /* artwork is optional */
        }
      }
      success = true;
    } catch (err) {
      if (!download.signal.aborted) console.error('Failed to save track offline:', err);
    }
    downloads.delete(download);
    if (success) await refreshSaved();
    endProgress(id, success);
    if (success) return 'saved';
    // The user who asked for it is gone: nothing to tell.
    return download.signal.aborted ? 'busy' : 'failed';
  }

  async function removeTrack(id: number): Promise<void> {
    try {
      const existing = await db.getTrack(id);
      await db.deleteTrack(id, existing ? existing.key : undefined);
      broadcast({ type: 'end', id: null, changed: true });
    } finally {
      await refreshSaved();
    }
  }

  async function savePlaylist(list: DownloadTrack[]): Promise<PlaylistSaveResult | null> {
    // Fresh read (another tab may have saved some since), published so the
    // playlist button's saved count is current when the run starts.
    const savedIds = new Set(visible(await refreshSaved()).map((t) => t.id));
    const user = viewer;
    const seen = new Set<number>();
    const pending = list.filter((t) => {
      if (seen.has(t.id) || savedIds.has(t.id) || progress.has(t.id)) return false;
      seen.add(t.id);
      return true;
    });
    if (!pending.length) return null;

    const run: PlaylistRun = { trackIds: pending.map((t) => t.id), done: 0, total: pending.length, currentId: null };
    runs = [...runs, run];
    notify();

    let failed = 0;
    for (const track of pending) {
      if (viewer !== user) break;
      run.currentId = track.id;
      notify();
      // 'busy' means another tab (or a single save here) started it since we
      // filtered; it is not ours to count as a failure.
      const outcome = await saveTrack(track);
      if (outcome === 'failed') failed++;
      run.done++;
    }

    runs = runs.filter((r) => r !== run);
    notify();
    return viewer === user ? { attempted: pending.length, failed } : null;
  }

  async function removePlaylist(ids: number[]): Promise<void> {
    for (const id of ids) {
      try {
        const existing = await db.getTrack(id);
        if (existing) await db.deleteTrack(id, existing.key);
      } catch {
        /* keep going */
      }
    }
    broadcast({ type: 'end', id: null, changed: true });
    await refreshSaved();
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      if (!loadStarted) void refreshSaved();
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    setViewer,
    checkAccess,
    refreshSaved,
    async updateSaved(current) {
      const saved = new Map((await refreshSaved()).map((t) => [t.id, t]));
      let changed = false;
      for (const t of current) {
        const old = saved.get(t.id);
        if (!old) continue;
        // Another recording (converting one changes its length only by a
        // fraction of a second): the saved copy is replaced once it is here.
        if (t.duration > 0 && old.duration > 0 && Math.abs(t.duration - old.duration) > REPLACED_S) {
          await saveTrack(t);
          continue;
        }
        const { name, artist, icon_url, type } = t;
        if (old.name === name && old.artist === artist && old.icon_url === icon_url && old.type === type) continue;
        await db.changeTracks((s) => (s.id === t.id ? { ...s, name, artist, icon_url, type } : undefined));
        if (icon_url && icon_url !== old.icon_url) await deps.cacheIcon(icon_url).catch(() => {});
        changed = true;
      }
      if (!changed) return;
      broadcast({ type: 'end', id: null, changed: true });
      await refreshSaved();
    },
    saveTrack,
    removeTrack,
    savePlaylist,
    removePlaylist,
    hasActiveLocalWork() {
      if (runs.length) return true;
      for (const entry of progress.values()) if (entry.local) return true;
      return false;
    },
    dispose() {
      if (channel) channel.onmessage = null;
      if (pruneTimer) clearInterval(pruneTimer);
      pruneTimer = null;
      listeners.clear();
    },
  };
}
