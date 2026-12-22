// Track artwork (or an icon for its type) with the download percentage over
// it while the track is being saved for offline.

import type { TrackType } from '../../api/types';
import { percentText, type OfflineStatus } from '../../offline';
import CoverArt from '../CoverArt';

export interface TrackIconProps {
  iconUrl: string | null;
  /** Square size in px. */
  size?: number;
  type?: TrackType;
  /** Offline state of the track; omit to show no offline indicators. */
  offline?: { status: OfflineStatus; fraction: number | null };
}

export default function TrackIcon({ iconUrl, size = 48, type, offline }: TrackIconProps) {
  return (
    <>
      <CoverArt src={iconUrl} size={size} kind={type} />
      {offline?.status === 'downloading' && (
        <div className="offline-progress-overlay">{percentText(offline.fraction)}</div>
      )}
    </>
  );
}
