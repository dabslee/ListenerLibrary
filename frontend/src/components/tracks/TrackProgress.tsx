// How far the listener is in a podcast or audiobook track: a small bar with
// "12 min left", or "Played".
//
// Rows that aren't playing show the best-known saved position
// (player.getPodcastPosition: live/local progress, else the server value).
// The row of the track that is currently loaded subscribes to the fast
// player-time context instead, so only that one row re-renders as it plays.

import type { Track } from '../../api/types';
import { formatLong } from '../../lib/format';
import { useOwnPlayer, useOwnPlayerTime } from '../../player/context';
import { isFinished } from '../../player/logic';
import { Meter } from '../PageParts';

type ProgressTrack = Pick<Track, 'id' | 'duration' | 'position'> & Partial<Pick<Track, 'position_recorded_at_ms'>>;

export function ProgressView({ position, duration }: { position: number; duration: number }) {
  if (isFinished(position, duration)) {
    return (
      <span>
        <i className="fas fa-check me-1" aria-hidden="true"></i>Played
      </span>
    );
  }
  // Barely started counts as not started: just the length.
  if (position < 5) return <span>{formatLong(duration)}</span>;
  return (
    <>
      <Meter className="track-progress" fraction={duration > 0 ? position / duration : 0} label="Progress" />
      <span className="podcast-progress-time">{formatLong(duration - position)} left</span>
    </>
  );
}

function LiveProgress({ track }: { track: ProgressTrack }) {
  const time = useOwnPlayerTime();
  return <ProgressView position={time.position} duration={time.duration > 0 ? time.duration : track.duration} />;
}

export default function TrackProgress({ track }: { track: ProgressTrack }) {
  const player = useOwnPlayer();
  if (player.currentTrack?.id === track.id && !player.ended) return <LiveProgress track={track} />;
  return (
    <ProgressView
      position={player.getPodcastPosition(track.id, track.position, track.position_recorded_at_ms)}
      duration={track.duration}
    />
  );
}
