// One track in a list (port of partials/track_list_items.html): icon with
// offline indicators, name with podcast/transcript icons, artist, podcast
// progress and the track menu. Clicking the body plays the track.
//
// Reusable outside the library page (e.g. playlist detail):
//
//   <TrackRow
//     track={t}
//     onPlay={() => player.playPlaylist(ref, items, i)}   // default: player.playTrack(track)
//     highlight={player.currentTrack?.id === t.id}
//     as="li" iconSize={40}
//     leading={<i className="fas fa-grip-vertical me-3" {...dragListeners} />}
//     trailing={<RemoveButton />}
//     menu={{ playlists, onTrackChange, onDeleted, extras: (close) => <...> }}
//     rootRef={setNodeRef} style={dndStyle}
//   />
//
// The sub-parts (TrackIcon, TrackTitle, PodcastProgress, TrackMenu) are
// exported too, for rows that need a different layout.
//
// The row is memoized and doesn't subscribe to player state (only the stable
// actions), so pass stable props (memoized `menu`, `onPlay`) to keep a list
// from re-rendering every row when its page re-renders. PodcastProgress
// still follows the player on its own.

import { memo, type CSSProperties, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import type { Track } from '../../api/types';
import { formatDateTime } from '../../lib/format';
import { isRowActivationKey } from '../../lib/rowKeys';
import { useOfflineTrack } from '../../offline';
import { usePlayerActions } from '../../player/context';
import PodcastProgress from './ProgressBar';
import TrackIcon from './TrackIcon';
import TrackMenu, { type TrackMenuProps } from './TrackMenu';

/** Track name with the podcast / transcript icons; `children` go after them (e.g. a now-playing icon). */
export function TrackTitle({ track, className = 'mb-1', children }: { track: Track; className?: string; children?: ReactNode }) {
  const transcribedTitle =
    track.transcript_status === 'completed' ? 'Transcribed' : `Transcript ${track.transcript_status}`;
  return (
    <h6 className={className}>
      {track.name}
      {track.type === 'podcast' && (
        <>
          <i className="fas fa-book ms-2 text-secondary" title="Podcast"></i>
          {track.transcript_status !== 'none' && (
            <i className="fas fa-font ms-1 text-secondary" title={transcribedTitle}></i>
          )}
        </>
      )}
      {children}
    </h6>
  );
}

export interface TrackRowProps {
  track: Track;
  /** Row body click. Defaults to player.playTrack(track). */
  onPlay?: (track: Track) => void;
  /** Mark the row (e.g. the track that is currently playing). */
  highlight?: boolean;
  /** Root element: 'div' inside a .list-group div (default), 'li' inside a ul. */
  as?: 'div' | 'li';
  /** Icon size in px (default 50). */
  iconSize?: number;
  /**
   * Rendered before the icon, outside the clickable area (e.g. a drag handle),
   * so a control here stays its own control for assistive technology.
   */
  leading?: ReactNode;
  /** Rendered after the podcast progress, before the menu button (e.g. a remove button). */
  trailing?: ReactNode;
  /** Show "Last played <local date/time>" under the artist. */
  showLastPlayed?: boolean;
  /** Track menu options; false hides the kebab button. */
  menu?: Omit<TrackMenuProps, 'track' | 'offline'> | false;
  /** For drag-and-drop libraries (dnd-kit setNodeRef / transform style). */
  rootRef?: Ref<HTMLElement>;
  style?: CSSProperties;
  className?: string;
}

function TrackRow({
  track,
  onPlay,
  highlight = false,
  as = 'div',
  iconSize = 50,
  leading,
  trailing,
  showLastPlayed = false,
  menu = {},
  rootRef,
  style,
  className,
}: TrackRowProps) {
  const { playTrack } = usePlayerActions();
  const offline = useOfflineTrack(track);
  const play = () => (onPlay ? onPlay(track) : playTrack(track));
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target === e.currentTarget && isRowActivationKey(e)) {
      e.preventDefault();
      play();
    }
  };

  const Root = as;
  const classes = [
    'list-group-item list-group-item-action d-flex justify-content-between align-items-center track-item',
    highlight && 'border-start border-4 border-primary',
    className,
  ]
    .filter(Boolean)
    .join(' ');
  const lastPlayed = showLastPlayed ? formatDateTime(track.last_played) : '';

  return (
    <Root
      ref={rootRef as Ref<HTMLDivElement & HTMLLIElement>}
      className={classes}
      style={style}
      data-testid={`track-item-${track.id}`}
      aria-current={highlight ? 'true' : undefined}
    >
      <div className="flex-grow-1 d-flex align-items-center">
        {leading}
        <div className="flex-grow-1 d-flex align-items-center" style={{ cursor: 'pointer' }} role="button" tabIndex={0} onClick={play} onKeyDown={onKeyDown}>
          <TrackIcon className="me-3" iconUrl={track.icon_url} name={track.name} size={iconSize} offline={offline} />
          <div>
            <TrackTitle track={track} />
            {track.artist && (
              <p className="mb-1">
                <small className="text-muted">By {track.artist}</small>
              </p>
            )}
            {lastPlayed && (
              <p className="mb-1">
                <small className="text-muted">Last played {lastPlayed}</small>
              </p>
            )}
          </div>
        </div>
      </div>
      <div className="d-flex align-items-center justify-content-end" style={{ minWidth: 150 }}>
        {track.type === 'podcast' && <PodcastProgress track={track} />}
        {trailing}
        {menu && <TrackMenu track={track} offline={offline} {...menu} />}
      </div>
    </Root>
  );
}

export default memo(TrackRow);
