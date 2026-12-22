// One track in a list: artwork, name, a line of details (artist, progress,
// last played) and the track menu. Clicking the row plays the track, or
// plays/pauses it when it is the one in the player.
//
//   <TrackRow
//     track={t}
//     onPlay={(t) => player.playPlaylist(ref, items, i)}   // default: player.playTrack(t)
//     menu={{ playlists, onTrackChange, onDeleted, extras: (track, close) => <...> }}
//     leading={<DragHandle />} rootRef={setNodeRef} style={dndStyle}
//   />
//
// The row is memoized and doesn't subscribe to player state (only the stable
// actions), so pass stable props (memoized `menu`, `onPlay`) to keep a list
// from re-rendering every row when its page re-renders. RowPlayOverlay and
// TrackProgress follow the player on their own.

import { memo, type CSSProperties, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import type { Track } from '../../api/types';
import { formatAgo, formatDateTime, formatTime } from '../../lib/format';
import { isSpoken } from '../../lib/media';
import { isRowActivationKey } from '../../lib/rowKeys';
import { useOfflineTrack } from '../../offline';
import { usePlayer, usePlayerActions } from '../../player/context';
import RowPlayOverlay from './NowPlaying';
import TrackIcon from './TrackIcon';
import TrackMenu, { type TrackMenuProps } from './TrackMenu';
import TrackProgress from './TrackProgress';

export interface TrackRowProps {
  track: Track;
  /** Start this track (it isn't the one in the player). Defaults to player.playTrack(track). */
  onPlay?: (track: Track) => void;
  as?: 'div' | 'li';
  /** Show this number instead of artwork (chapters of a book, which share its cover). */
  number?: number;
  /** Leave the artist out (the page already names it). */
  hideArtist?: boolean;
  /** Rendered before the row's button, e.g. a drag handle. */
  leading?: ReactNode;
  /** Show when the track was last played. */
  showLastPlayed?: boolean;
  /** Track menu options; false hides the menu button. */
  menu?: Omit<TrackMenuProps, 'track' | 'offline'> | false;
  /** For drag-and-drop (dnd-kit setNodeRef / transform style). */
  rootRef?: Ref<HTMLElement>;
  style?: CSSProperties;
}

const TRANSCRIPT_TITLES = { completed: 'Has a transcript', pending: 'Transcript pending', processing: 'Transcribing', failed: 'Transcript failed' };

/** aria-current, for the few things that need the row itself to know. */
function CurrentMarker({ trackId }: { trackId: number }) {
  return usePlayer().currentTrack?.id === trackId ? <span className="visually-hidden">(current track)</span> : null;
}

function TrackRow({ track, onPlay, as: Root = 'div', number, hideArtist, leading, showLastPlayed, menu = {}, rootRef, style }: TrackRowProps) {
  const { playTrack, toggleIfCurrent } = usePlayerActions();
  const offline = useOfflineTrack(track);
  const activate = () => {
    if (toggleIfCurrent(track.id)) return;
    if (onPlay) onPlay(track);
    else playTrack(track);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target === e.currentTarget && isRowActivationKey(e)) {
      e.preventDefault();
      activate();
    }
  };

  const spoken = isSpoken(track.type);
  const artist = hideArtist ? null : track.artist;
  const lastPlayed = showLastPlayed ? formatAgo(track.last_played) : '';
  const details: Array<{ className?: string; content: ReactNode }> = [];
  if (artist) details.push({ className: 'grow', content: <span className="grow">{artist}</span> });
  if (spoken) details.push({ content: <TrackProgress track={track} /> });
  if (lastPlayed) {
    details.push({
      // A phone has no room for it beside the progress.
      className: spoken ? 'track-ago' : undefined,
      content: <span title={`Last played ${formatDateTime(track.last_played)}`}>{lastPlayed}</span>,
    });
  }

  return (
    <Root
      ref={rootRef as Ref<HTMLDivElement & HTMLLIElement>}
      className="track-row"
      style={style}
      data-testid={`track-item-${track.id}`}
      data-track-id={track.id}
    >
      {leading}
      <div className="track-body" role="button" tabIndex={0} onClick={activate} onKeyDown={onKeyDown}>
        <span className={`track-lead${number !== undefined ? ' track-number' : ''}`}>
          {number !== undefined ? number : <TrackIcon iconUrl={track.icon_url} type={track.type} offline={offline} />}
          <RowPlayOverlay trackId={track.id} />
        </span>
        <span className="flex-grow-1 min-w-0">
          <span className="track-name d-block">
            {track.name} <CurrentMarker trackId={track.id} />
          </span>
          {(details.length > 0 || offline.status === 'saved') && (
            <span className="track-sub">
              {offline.status === 'saved' && <i className="fas fa-circle-down text-success" title="Saved on this device"></i>}
              {details.map((d, i) => (
                <span key={i} className={['track-sub', d.className].filter(Boolean).join(' ')}>
                  {i > 0 && <span aria-hidden="true">·</span>}
                  {d.content}
                </span>
              ))}
              {track.transcript_status !== 'none' && (
                <i
                  className={`fas ${track.transcript_status === 'failed' ? 'fa-triangle-exclamation' : 'fa-align-left'}`}
                  title={TRANSCRIPT_TITLES[track.transcript_status]}
                ></i>
              )}
            </span>
          )}
        </span>
        {!spoken && <span className="track-time tabular">{formatTime(track.duration)}</span>}
      </div>
      {menu && <TrackMenu track={track} offline={offline} {...menu} />}
    </Root>
  );
}

export default memo(TrackRow);
