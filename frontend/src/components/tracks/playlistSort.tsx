// Playlist ordering for the track menu's "Add to Playlist" list (port of
// static/js/playlist-sort.js). Picking a key uses its natural direction,
// picking the active key again reverses it. The choice is shared by every
// list on the page and remembered on this device under the same
// localStorage key the old frontend used.

import { useCallback, useEffect, useState } from 'react';

export type PlaylistSortKey = 'name' | 'updated';
export type SortDir = 'asc' | 'desc';
export interface PlaylistSortState {
  key: PlaylistSortKey;
  dir: SortDir;
}

/** What sortPlaylists needs; updated_at is an ISO string. */
export interface SortablePlaylist {
  id: number;
  name: string;
  updated_at?: string;
}

const STORAGE_KEY = 'playlistSort';
const CHANGE_EVENT = 'll:playlistsort';
const DEFAULT_DIR: Record<PlaylistSortKey, SortDir> = { name: 'asc', updated: 'desc' };
const ICONS: Record<PlaylistSortKey, Record<SortDir, string>> = {
  name: { asc: 'fa-arrow-down-a-z', desc: 'fa-arrow-down-z-a' },
  updated: { asc: 'fa-arrow-down-1-9', desc: 'fa-arrow-down-9-1' },
};
const TITLES: Record<PlaylistSortKey, Record<SortDir, string>> = {
  name: { asc: 'Name, A to Z', desc: 'Name, Z to A' },
  updated: { asc: 'Date modified, oldest first', desc: 'Date modified, newest first' },
};

function load(): PlaylistSortState {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null') as Partial<PlaylistSortState> | null;
    if (saved && saved.key && saved.key in DEFAULT_DIR && (saved.dir === 'asc' || saved.dir === 'desc')) {
      return { key: saved.key, dir: saved.dir };
    }
  } catch {
    /* storage unavailable */
  }
  return { key: 'name', dir: 'asc' };
}

// Module-level copy so every list agrees even when localStorage is unavailable.
let current: PlaylistSortState = load();

export function usePlaylistSort(): [PlaylistSortState, (key: PlaylistSortKey) => void] {
  const [state, setState] = useState(current);

  useEffect(() => {
    const sync = () => setState(current);
    window.addEventListener(CHANGE_EVENT, sync);
    return () => window.removeEventListener(CHANGE_EVENT, sync);
  }, []);

  const choose = useCallback((key: PlaylistSortKey) => {
    current =
      key === current.key ? { key, dir: current.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: DEFAULT_DIR[key] };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
    } catch {
      /* storage unavailable */
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }, []);

  return [state, choose];
}

export function sortPlaylists<T extends SortablePlaylist>(list: readonly T[], state: PlaylistSortState): T[] {
  const time = (p: T) => (p.updated_at ? Date.parse(p.updated_at) || 0 : 0);
  const sorted = [...list].sort((a, b) =>
    state.key === 'updated'
      ? time(a) - time(b) || a.id - b.id
      : a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }),
  );
  return state.dir === 'asc' ? sorted : sorted.reverse();
}

export function PlaylistSortControls({
  state,
  onChoose,
}: {
  state: PlaylistSortState;
  onChoose: (key: PlaylistSortKey) => void;
}) {
  const button = (key: PlaylistSortKey, label: string) => {
    const active = key === state.key;
    const dir = active ? state.dir : DEFAULT_DIR[key];
    return (
      <button
        type="button"
        className={`btn ${active ? 'btn-secondary' : 'btn-outline-secondary'}`}
        aria-pressed={active}
        title={`Sort: ${TITLES[key][dir]}`}
        onClick={() => onChoose(key)}
      >
        {label}
        <i className={`fas sort-dir ms-1 ${ICONS[key][dir]}`}></i>
      </button>
    );
  };
  return (
    <div className="btn-group btn-group-sm playlist-sort-controls" role="group" aria-label="Sort playlists">
      {button('name', 'Name')}
      {button('updated', 'Date modified')}
    </div>
  );
}
