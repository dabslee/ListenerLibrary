import { usePlayer } from '../../player/context';

/** Three bars, moving while the audio plays. */
export function NowPlayingBars({ playing }: { playing: boolean }) {
  return (
    <span className={`eq${playing ? ' playing' : ''}`} role="img" aria-label={playing ? 'Now playing' : 'Paused'}>
      <span></span>
      <span></span>
      <span></span>
    </span>
  );
}

/**
 * Over a row's artwork: a play icon on hover, or the bars while it is the
 * player's current track. Only this small part follows the player, not the
 * whole row; the row colors its title with CSS (:has(.eq)).
 */
export default function RowPlayOverlay({ trackId }: { trackId: number }) {
  const { currentTrack, isPlaying } = usePlayer();
  return (
    <span className="track-overlay">
      {currentTrack?.id === trackId ? (
        <NowPlayingBars playing={isPlaying} />
      ) : (
        <i className="fas fa-play" aria-hidden="true"></i>
      )}
    </span>
  );
}
