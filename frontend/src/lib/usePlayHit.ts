import { useCallback } from 'react';
import { getPlaylist } from '../api/endpoints';
import type { TranscriptSearchHit } from '../api/types';
import { usePlayerActions } from '../player/context';

/**
 * Play a transcript search hit from the moment the words are spoken (not from
 * any saved position). A hit that names its playlist plays in it; if that
 * can't be loaded, the track still plays on its own.
 */
export function usePlayHit(): (hit: TranscriptSearchHit) => void {
  const player = usePlayerActions();
  return useCallback(
    (hit) => {
      const at = { position: hit.start_time, exactPosition: true };
      if (!hit.playlist) return player.playTrack(hit.track, at);
      const isLatest = player.claimStart();
      getPlaylist(hit.playlist.id)
        .then((pl) => {
          if (!isLatest()) return;
          const index = pl.items.findIndex((t) => t.id === hit.track.id);
          if (index >= 0) player.playPlaylist({ id: pl.id, name: pl.name }, pl.items, index, at);
          else player.playTrack(hit.track, at);
        })
        .catch(() => {
          if (isLatest()) player.playTrack(hit.track, at);
        });
    },
    [player],
  );
}
