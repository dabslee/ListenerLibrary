import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { memo, type CSSProperties } from 'react';
import type { Track } from '../../api/types';
import TrackRow, { type TrackRowProps } from '../tracks/TrackRow';

interface Props extends Pick<TrackRowProps, 'number' | 'hideArtist' | 'menu'> {
  track: Track;
  /** Reordering: show the drag handle. */
  sorting: boolean;
  /** Pass stable callbacks: the row is memoized. */
  onPlay(track: Track): void;
}

/** One track on the playlist page: a TrackRow that can be dragged into place. */
function PlaylistTrackRow({ track, sorting, ...row }: Props) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: track.id,
    disabled: !sorting,
  });

  const style: CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition,
    ...(isDragging ? { zIndex: 3, background: 'var(--ll-surface-3)', boxShadow: 'var(--ll-shadow)' } : {}),
  };

  return (
    <TrackRow
      {...row}
      as="li"
      track={track}
      rootRef={setNodeRef}
      style={style}
      leading={
        sorting && (
          <span
            ref={setActivatorNodeRef}
            className="drag-handle"
            title="Drag to reorder"
            {...attributes}
            {...listeners}
            aria-label={`Reorder ${track.name}`}
          >
            <i className="fas fa-grip-vertical" aria-hidden="true"></i>
          </span>
        )
      }
    />
  );
}

export default memo(PlaylistTrackRow);
