// Public interface of the offline layer. Pages import from '../offline'.
//
// The download manager itself is in store.ts; this module owns the app-wide
// store instance and the React hooks around it, plus service worker
// registration. Hooks toast like the old offline.js did.

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useToast } from '../components/Toasts';
import { getTrackAccess } from '../api/endpoints';
import type { PlayableTrack } from '../player/context';
import { removeBook, saveBook, tidyBooks } from './book';
import * as db from './db';
import {
  CHANNEL_NAME,
  MEDIA_CACHE_NAME,
  createOfflineStore,
  percentText,
  summarizePlaylist,
  toDownloadTrack,
  type OfflineSnapshot,
  type OfflineStore,
} from './store';

export type OfflineStatus = 'none' | 'downloading' | 'saved';

export interface OfflineTrackState {
  status: OfflineStatus;
  /** 0..1 while downloading and the size is known; null otherwise. */
  fraction: number | null;
  save(): Promise<void>;
  remove(): Promise<void>;
}

export interface OfflinePlaylistState {
  total: number;
  savedCount: number;
  downloadingCount: number;
  /** Overall 0..1 across the playlist while downloading; null otherwise. */
  fraction: number | null;
  allSaved: boolean;
  /**
   * Set while this playlist's "Save for offline" run is going in this tab:
   * `done` of `total` tracks finished, the current one at `currentFraction`.
   */
  saving: { done: number; total: number; currentFraction: number | null } | null;
  /** The tracks are saved and their book is on its way. */
  savingBook: boolean;
  saveAll(): Promise<void>;
  /** Asks for confirmation first (as the old playlist button did). */
  removeAll(): Promise<void>;
}

// ---- App-wide store ---------------------------------------------------------

async function cacheIcon(url: string): Promise<void> {
  if (typeof caches === 'undefined') return;
  const resp = await fetch(url, { mode: 'no-cors' });
  const cache = await caches.open(MEDIA_CACHE_NAME);
  await cache.put(url, resp);
}

const ACCESS_REFRESH_MS = 60_000;

/** The most ids one request may ask about. */
const ACCESS_BATCH = 5000;

async function getAccess(ids: number[]) {
  const answer = await getTrackAccess(ids.slice(0, ACCESS_BATCH));
  if (ids.length > ACCESS_BATCH) {
    const rest = await getAccess(ids.slice(ACCESS_BATCH));
    if (rest.user_id !== answer.user_id) throw new Error('Someone else signed in');
    answer.track_ids.push(...rest.track_ids);
  }
  return answer;
}

const store: OfflineStore = createOfflineStore({
  db,
  fetch: (input, init) => fetch(input, init),
  channel: typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL_NAME) : null,
  cacheIcon,
  getAccess,
  now: () => Date.now(),
});

// Downloads run in this tab. SPA navigation keeps them going, but closing or
// reloading the tab (or following a link to a Django-rendered page) cancels
// them, so ask first.
/** Books being saved because the user asked for it, not to bring them up to date. */
let savingBooks = 0;
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (event) => {
    if (store.hasActiveLocalWork() || savingBooks) {
      event.preventDefault();
      event.returnValue = '';
    }
  });

  // A book goes with the last of its tracks, wherever that was removed.
  let saved = 0;
  store.subscribe(() => {
    const { size } = store.getSnapshot().savedIds;
    if (size < saved) {
      // All that are on this device, also another user's.
      void db.getTracks().then((tracks) => tidyBooks(new Set(tracks.map((t) => t.id)))).catch(() => {});
    }
    saved = size;
  });

  // A playlist may have been shared or unshared meanwhile.
  let checked = Date.now();
  const check = () => {
    checked = Date.now();
    void store.checkAccess();
  };
  window.addEventListener('online', check);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - checked > ACCESS_REFRESH_MS) check();
  });
}

/** Tell the downloads who is signed in: they show only what that user has access to. */
export const setDownloadsViewer = store.setViewer;

/** The whole offline state (the user's saved tracks, in-flight downloads, playlist runs), live. */
export function useOfflineSnapshot(): OfflineSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/** Bring the copies saved on this device in line with what the server says about these tracks. */
export const updateSavedTracks = (tracks: readonly PlayableTrack[]): Promise<void> => store.updateSaved(tracks.map(toDownloadTrack));

/** A track that was deleted: nothing could remove its saved copy later. */
export const dropSavedTrack = (id: number): Promise<void> => store.removeTrack(id);

/** A track that got new audio: download it again if it is saved here. */
export async function renewSavedTrack(track: PlayableTrack): Promise<void> {
  if ((await store.refreshSaved()).some((t) => t.id === track.id)) await store.saveTrack(toDownloadTrack(track));
}

/** Ask the browser not to clear the downloads when space runs low. It may say no. */
function keepStorage() {
  void navigator.storage?.persist?.().catch(() => {});
}

// ---- Hooks ------------------------------------------------------------------

/** Offline status + actions for one track (live-updates across tabs). */
export function useOfflineTrack(track: PlayableTrack | null): OfflineTrackState {
  const toast = useToast();
  const id = track ? track.id : null;
  // Select primitives so a progress tick only re-renders the affected rows.
  const status = useSyncExternalStore(
    store.subscribe,
    () => statusOf(store.getSnapshot(), id),
    () => statusOf(store.getSnapshot(), id),
  );
  const fraction = useSyncExternalStore(
    store.subscribe,
    () => fractionOf(store.getSnapshot(), id),
    () => fractionOf(store.getSnapshot(), id),
  );

  const save = useCallback(async () => {
    if (!track || !track.stream_url) return;
    keepStorage();
    const outcome = await store.saveTrack(toDownloadTrack(track));
    // 'busy': already downloading (here or in another tab); the menu shows
    // that, so there is nothing to report.
    if (outcome === 'saved') toast(`"${track.name}" saved for offline.`, 'success');
    else if (outcome === 'failed') toast(`Couldn't save "${track.name}" for offline.`, 'error');
  }, [track, toast]);

  const remove = useCallback(async () => {
    if (!track) return;
    try {
      await store.removeTrack(track.id);
      toast(`Removed "${track.name || 'track'}" from offline downloads.`, 'success');
    } catch (err) {
      console.error('Failed to remove offline track:', err);
      toast("Couldn't remove the offline download.", 'error');
    }
  }, [track, toast]);

  return { status, fraction, save, remove };
}

function statusOf(snap: OfflineSnapshot, id: number | null): OfflineStatus {
  if (id == null) return 'none';
  if (snap.progress.has(id)) return 'downloading';
  return snap.savedIds.has(id) ? 'saved' : 'none';
}

function fractionOf(snap: OfflineSnapshot, id: number | null): number | null {
  return id == null ? null : (snap.progress.get(id)?.fraction ?? null);
}

/** ": message" for a toast, or "." when the error has none. */
function errorReason(err: unknown): string {
  return err instanceof Error && err.message ? `: ${err.message}` : '.';
}

/** Offline status + actions for a whole playlist's tracks. */
export function useOfflinePlaylist(tracks: PlayableTrack[], playlistId: number, ebookId: number | null): OfflinePlaylistState {
  const toast = useToast();
  const snap = useOfflineSnapshot();
  const ids = useMemo(() => tracks.map((t) => t.id), [tracks]);
  const summary = useMemo(() => summarizePlaylist(snap, ids), [snap, ids]);
  const runActive = summary.run !== null;

  // The book goes with the saved tracks: also one that was added, replaced or
  // lined up further since, and after signing in again (which clears it).
  const anySaved = summary.savedCount > 0;
  const [savingBook, setSavingBook] = useState(false);
  useEffect(() => {
    if (!anySaved || !navigator.onLine) return;
    saveBook(playlistId).catch((err) => console.error('Failed to save the book offline:', err));
  }, [anySaved, ebookId, playlistId]);

  const saveAll = useCallback(async () => {
    if (runActive) return;
    keepStorage();
    let result: Awaited<ReturnType<typeof store.savePlaylist>>;
    try {
      result = await store.savePlaylist(tracks.filter((t) => t.stream_url).map(toDownloadTrack));
    } catch (err) {
      console.error('Error saving playlist:', err);
      toast(`Couldn't save the playlist${errorReason(err)}`, 'error');
      return;
    }
    if (!result) return; // everything already saved or downloading
    let bookSaved = true;
    if (ebookId !== null) {
      savingBooks++;
      setSavingBook(true);
      bookSaved = await saveBook(playlistId).then(() => true, () => false);
      setSavingBook(false);
      savingBooks--;
    }
    if (!bookSaved) {
      toast(`Couldn't save the book for offline.${result.failed ? ` ${result.failed} of the tracks failed, too.` : ' The tracks are saved.'}`, 'error');
    } else if (result.failed) {
      toast(`Playlist saved with ${result.failed} failed track${result.failed === 1 ? '' : 's'}.`, 'error');
    } else {
      toast('Playlist saved for offline.', 'success');
    }
  }, [runActive, tracks, playlistId, ebookId, toast]);

  const removeAll = useCallback(async () => {
    if (runActive) return;
    if (!window.confirm('Remove all downloaded tracks in this playlist from this device?')) return;
    try {
      await store.removePlaylist(ids);
      await removeBook(playlistId);
    } catch (err) {
      console.error('Error removing playlist downloads:', err);
      toast(`Couldn't remove the downloads${errorReason(err)}`, 'error');
      return;
    }
    toast('Playlist downloads removed.', 'success');
  }, [runActive, ids, playlistId, toast]);

  return {
    total: summary.total,
    savedCount: summary.savedCount,
    downloadingCount: summary.downloadingCount,
    fraction: summary.fraction,
    allSaved: summary.allSaved,
    saving: summary.run
      ? { done: summary.run.done, total: summary.run.total, currentFraction: summary.runCurrentFraction }
      : null,
    savingBook,
    saveAll,
    removeAll,
  };
}

// ---- Presentation helpers (labels/icons of the old offline UI) -----------------

export { percentText };

export interface OfflineControl {
  label: string;
  /** Font Awesome classes for the leading icon (includes `me-2`). */
  iconClass: string;
  disabled: boolean;
}

/** The track menu's "Save for offline" item, as the old setTriggerState/renderProgressUI drew it. */
export function describeTrackOffline(state: Pick<OfflineTrackState, 'status' | 'fraction'>): OfflineControl {
  if (state.status === 'downloading') {
    return { label: `Saving… ${percentText(state.fraction)}`, iconClass: 'fas fa-spinner fa-spin me-2', disabled: true };
  }
  if (state.status === 'saved') {
    return { label: 'Remove download', iconClass: 'fas fa-circle-check text-success me-2', disabled: false };
  }
  return { label: 'Save for offline', iconClass: 'fas fa-download me-2', disabled: false };
}

/**
 * The playlist page's offline button. Click: `allSaved ? removeAll() :
 * saveAll()`.
 */
export function describePlaylistOffline(state: OfflinePlaylistState): OfflineControl {
  if (state.saving) {
    const { done, total, currentFraction } = state.saving;
    const step = `Saving ${Math.min(done + 1, total)}/${total}`;
    return {
      label: currentFraction != null ? `${step} — ${percentText(currentFraction)}` : `${step}…`,
      iconClass: 'fas fa-spinner fa-spin me-2',
      disabled: true,
    };
  }
  if (state.allSaved) {
    return { label: 'Remove downloads', iconClass: 'fas fa-circle-check me-2', disabled: false };
  }
  return {
    label: state.savedCount > 0 ? `Save remaining (${state.total - state.savedCount})` : 'Save for offline',
    iconClass: 'fas fa-download me-2',
    disabled: state.total === 0,
  };
}

// ---- Online status ----------------------------------------------------------

function subscribeOnline(listener: () => void): () => void {
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
}

/** navigator.onLine, live. */
export function useOnlineStatus(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
}

// ---- Service worker ---------------------------------------------------------

/** Register /sw.js (scope /). Called once from main.tsx. */
export function registerServiceWorker(): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  // The Vite dev server can't serve the worker properly (no Django-stamped
  // version, /static/ is proxied), so dev skips it unless opted in with
  // localStorage['ll-sw-dev'] = '1'.
  if (import.meta.env.DEV) {
    let optedIn = false;
    try {
      optedIn = localStorage.getItem('ll-sw-dev') === '1';
    } catch {
      /* storage blocked */
    }
    if (!optedIn) return;
  }
  const register = () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((err) => {
      console.error('Service worker registration failed:', err);
    });
  };
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}
