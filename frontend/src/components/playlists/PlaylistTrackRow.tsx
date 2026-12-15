import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { memo, type CSSProperties, type KeyboardEvent } from 'react';
import type { Track } from '../../api/types';
import { isRowActivationKey } from '../../lib/rowKeys';
import { useOfflineTrack } from '../../offline';
import PodcastProgress from '../tracks/ProgressBar';
import TrackIcon from '../tracks/TrackIcon';
import { TrackTitle } from '../tracks/TrackRow';

interface Props {
  track: Track;
  isOwner: boolean;
  /** Drag-and-drop reordering on (owner, and no title filter active). */
  sortable: boolean;
  /** This track is loaded in the player. */
  isCurrent: boolean;
  /** ...and it is playing from this playlist (row is highlighted). */
  highlighted: boolean;
  /** The player is playing (only read when isCurrent; pass false otherwise so other rows don't re-render). */
  isPlaying: boolean;
  /** Pass stable callbacks: the row is memoized. */
  onPlay(track: Track): void;
  onRemove(track: Track): void;
}

/**
 * One track in the playlist page (port of partials/playlist_item_list.html).
 * Its layout differs from the library's TrackRow (drag handle, remove button,
 * no track menu), but it shares TrackIcon, TrackTitle and PodcastProgress.
 */
function PlaylistTrackRow({
  track,
  isOwner,
  sortable,
  isCurrent,
  highlighted,
  isPlaying,
  onPlay,
  onRemove,
}: Props) {
  const offline = useOfflineTrack(track);
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: track.id,
    disabled: !sortable,
  });

  const style: CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition,
    ...(isDragging ? { position: 'relative', zIndex: 3, opacity: 0.85 } : {}),
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget && isRowActivationKey(e)) {
      e.preventDefault();
      onPlay(track);
    }
  };

  const removeButton = (className: string) => (
    <div className={className}>
      <button
        type="button"
        className="btn btn-outline-danger btn-sm"
        title="Remove from Playlist"
        aria-label={`Remove ${track.name} from playlist`}
        onClick={(e) => {
          e.stopPropagation();
          onRemove(track);
        }}
      >
        <i className="fas fa-xmark"></i>
      </button>
    </div>
  );

  return (
    <li
      ref={setNodeRef}
      style={style}
      className={`list-group-item d-flex flex-column flex-lg-row justify-content-between${
        highlighted ? ' border-start border-4 border-primary' : ''
      }`}
      data-track-id={track.id}
      data-testid={`track-item-${track.id}`}
      aria-current={highlighted ? 'true' : undefined}
    >
      {/* The drag handle and the mobile remove button are siblings of the
          clickable (role="button") area, not inside it: children of a
          button are presentational to assistive technology. */}
      <div className="flex-grow-1 d-flex align-items-center">
        {isOwner && (
          <i
            ref={setActivatorNodeRef}
            className={`fas fa-grip-vertical me-3${sortable ? '' : ' text-muted opacity-25'}`}
            // touch-action: none lets touch drags reorder instead of scrolling the page.
            style={{ cursor: sortable ? 'move' : 'default', touchAction: 'none' }}
            title={sortable ? 'Drag to reorder' : 'Clear the title search to reorder'}
            {...attributes}
            {...listeners}
            aria-label={`Reorder ${track.name}`}
          ></i>
        )}
        <div
          className="flex-grow-1 d-flex align-items-center"
          style={{ cursor: 'pointer' }}
          role="button"
          tabIndex={0}
          onClick={() => onPlay(track)}
          onKeyDown={onKeyDown}
        >
          <TrackIcon className="me-3" iconUrl={track.icon_url} name={track.name} size={40} radius={4} offline={offline} />
          <div>
            <TrackTitle track={track} className="mb-0">
              {isCurrent && (
                <i
                  className={`fas ${isPlaying ? 'fa-volume-high' : 'fa-pause'} ms-2 text-primary`}
                  title={isPlaying ? 'Now playing' : 'Paused'}
                ></i>
              )}
            </TrackTitle>
            {track.artist && <small className="text-muted">By {track.artist}</small>}
          </div>
        </div>
        {isOwner && removeButton('mb-2 d-lg-none d-block text-end')}
      </div>
      <div className="d-flex flex-row align-items-center justify-content-end" style={{ minWidth: 150 }}>
        {track.type === 'podcast' && (
          <PodcastProgress track={track} className="w-100 me-3 mt-2 mt-lg-0" timeClassName="d-none d-lg-flex" />
        )}
        {isOwner && removeButton('mb-2 d-lg-block d-none')}
      </div>
    </li>
  );
}

export default memo(PlaylistTrackRow);
