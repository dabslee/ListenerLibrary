// Track artwork (or the music-note placeholder) with the offline indicators
// the old offline.js injected into .track-icon-holder: a percentage overlay
// while downloading and a green check badge once saved.

import { percentText, type OfflineStatus } from '../../offline';
import CoverArt from '../CoverArt';

export interface TrackIconProps {
  iconUrl: string | null;
  name: string;
  /** Square size in px (track list 50, playlist rows 40, search hits 32). */
  size?: number;
  radius?: number;
  /** Offline state of the track; omit to show no offline indicators. */
  offline?: { status: OfflineStatus; fraction: number | null };
  className?: string;
}

export default function TrackIcon({ iconUrl, name, size = 50, radius = 5, offline, className }: TrackIconProps) {
  return (
    <div className={`track-icon-holder${className ? ` ${className}` : ''}`}>
      <CoverArt src={iconUrl} alt={name} size={size} radius={radius} iconClassName={size < 40 ? 'small' : ''} />
      {offline?.status === 'downloading' && (
        <div className="offline-progress-overlay">{percentText(offline.fraction)}</div>
      )}
      {offline?.status === 'saved' && (
        <span className="offline-saved-badge" title="Saved for offline">
          <i className="fas fa-check"></i>
        </span>
      )}
    </div>
  );
}
