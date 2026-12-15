// Public interface of the offline layer. Pages import from '../offline'.
//
// SCAFFOLD STUB: the offline workstream replaces these bodies with the real
// download manager (port of static/js/offline.js) while keeping every
// exported name and signature below.

import type { PlayableTrack } from '../player/context';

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
  saveAll(): Promise<void>;
  removeAll(): Promise<void>;
}

/** Offline status + actions for one track (live-updates across tabs). */
export function useOfflineTrack(track: PlayableTrack | null): OfflineTrackState {
  void track;
  return { status: 'none', fraction: null, save: async () => {}, remove: async () => {} };
}

/** Offline status + actions for a whole playlist's tracks. */
export function useOfflinePlaylist(tracks: PlayableTrack[]): OfflinePlaylistState {
  return {
    total: tracks.length,
    savedCount: 0,
    downloadingCount: 0,
    fraction: null,
    allSaved: false,
    saveAll: async () => {},
    removeAll: async () => {},
  };
}

/** navigator.onLine, live. */
export function useOnlineStatus(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine;
}

/** Register /sw.js (scope /). Called once from main.tsx. */
export function registerServiceWorker(): void {}
