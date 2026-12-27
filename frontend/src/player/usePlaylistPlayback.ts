// Start (or pick up again) a playlist from anywhere: a card on the home page,
// the playlist page's main button.

import { useCallback } from 'react';
import { getPlaylist } from '../api/endpoints';
import type { PlaylistDetail, PlaylistKind, PlaylistRef, Track } from '../api/types';
import { useToast } from '../components/Toasts';
import { isSpoken } from '../lib/media';
import { useOwnPlayer, usePlayer } from './context';
import { resumeIndex } from './logic';

/** Podcasts and audiobooks pick up where the listener left off; music starts from the top. */
export const resumes = (kind: PlaylistKind): boolean => kind !== 'mixed' && kind !== null && isSpoken(kind);

export function usePlaylistPlayback() {
  const { playlist: current, currentTrack, isPlaying, ended, togglePlay, playPlaylist, claimStart, getPodcastPosition } = usePlayer();
  const ownTrackId = useOwnPlayer().currentTrack?.id;
  const toast = useToast();

  /** The track "Resume" goes to, or null when there is nothing to resume. */
  const resumePoint = useCallback(
    (kind: PlaylistKind, items: Track[]): number | null => {
      if (!resumes(kind)) return null;
      const loaded = items.findIndex((t) => t.id === ownTrackId);
      return resumeIndex(
        items,
        (i) => getPodcastPosition(items[i].id, items[i].position, items[i].position_recorded_at_ms),
        loaded >= 0 ? loaded : undefined,
      );
    },
    [getPodcastPosition, ownTrackId],
  );

  /** In the player and not played to its end. */
  const isCurrent = (id: number | undefined) => id !== undefined && current?.id === id && currentTrack !== null && !ended;

  const start = useCallback(
    (playlist: Pick<PlaylistDetail, 'id' | 'name' | 'kind' | 'items'>, opts: { shuffle?: boolean; trackId?: number } = {}) => {
      const { items } = playlist;
      if (!items.length) {
        toast('This playlist is empty.', 'warning');
        return;
      }
      const ref = { id: playlist.id, name: playlist.name };
      const picked = opts.trackId === undefined ? -1 : items.findIndex((t) => t.id === opts.trackId);
      if (opts.shuffle) playPlaylist(ref, items, 0, { shuffle: true });
      else playPlaylist(ref, items, picked >= 0 ? picked : (resumePoint(playlist.kind, items) ?? 0));
    },
    [playPlaylist, resumePoint, toast],
  );

  /** Play/pause the playlist if it is the one in the player, else load and start it. */
  const toggle = async (ref: PlaylistRef, trackId?: number): Promise<void> => {
    if (isCurrent(ref.id) && (trackId === undefined || currentTrack?.id === trackId)) {
      togglePlay();
      return;
    }
    const isLatest = claimStart();
    try {
      const playlist = await getPlaylist(ref.id);
      if (isLatest()) start(playlist, { trackId });
    } catch {
      if (isLatest()) toast(`Couldn't load "${ref.name}".`, 'error');
    }
  };

  return { start, toggle, resumePoint, isCurrent, isPlaying: (id: number | undefined) => isCurrent(id) && isPlaying };
}
