// Podcast resume-progress bar shown on track rows.
//
// Rows that aren't playing show the best-known saved position
// (player.getPodcastPosition: live/local progress, else the server value).
// The row of the track that is currently loaded subscribes to the fast
// player-time context instead, so only that one row re-renders as it plays
// (the old player.js updatePodcastProgressBar did this on every timeupdate).

import type { Track } from '../../api/types';
import { formatTime } from '../../lib/format';
import { usePlayer, usePlayerTime } from '../../player/context';

export interface PodcastProgressProps {
  track: Pick<Track, 'id' | 'duration' | 'position'> & Partial<Pick<Track, 'position_recorded_at_ms'>>;
  /** Classes for the wrapper (track list: "w-100 me-2"). */
  className?: string;
  /** Extra classes for the "0:12 / 1:00:00" line, e.g. "d-none d-lg-block". */
  timeClassName?: string;
}

export function ProgressView({
  position,
  duration,
  className = 'w-100 me-2',
  timeClassName,
}: {
  position: number;
  duration: number;
  className?: string;
  timeClassName?: string;
}) {
  const pct = duration > 0 ? Math.min(100, Math.max(0, (position / duration) * 100)) : 0;
  return (
    <div className={className}>
      <div className="progress" style={{ height: 5 }}>
        <div
          className="progress-bar"
          role="progressbar"
          style={{ width: `${pct}%` }}
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
        ></div>
      </div>
      <div className={`d-flex justify-content-end${timeClassName ? ` ${timeClassName}` : ''}`}>
        <small className="text-muted podcast-progress-time">
          {formatTime(position)} / {formatTime(duration)}
        </small>
      </div>
    </div>
  );
}

function LivePodcastProgress({ track, className, timeClassName }: PodcastProgressProps) {
  const time = usePlayerTime();
  const duration = time.duration > 0 ? time.duration : track.duration;
  return <ProgressView position={time.position} duration={duration} className={className} timeClassName={timeClassName} />;
}

export default function PodcastProgress({ track, className, timeClassName }: PodcastProgressProps) {
  const player = usePlayer();
  if (player.currentTrack?.id === track.id) {
    return <LivePodcastProgress track={track} className={className} timeClassName={timeClassName} />;
  }
  return (
    <ProgressView
      position={player.getPodcastPosition(track.id, track.position, track.position_recorded_at_ms)}
      duration={track.duration}
      className={className}
      timeClassName={timeClassName}
    />
  );
}
