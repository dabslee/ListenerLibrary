import { useEffect, useState } from 'react';
import { listPlaylists } from '../api/endpoints';
import type { PlaylistSummary } from '../api/types';

const NONE: PlaylistSummary[] = [];

/** The user's own playlists, for the track menus' "Add to playlist"; [] until loaded. */
export function useOwnPlaylists(reloadKey = 0): PlaylistSummary[] {
  const [playlists, setPlaylists] = useState(NONE);
  useEffect(() => {
    let cancelled = false;
    listPlaylists()
      .then((all) => !cancelled && setPlaylists(all.filter((p) => p.is_owner)))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);
  return playlists;
}
