// What plays next: the tracks queued by hand, then the rest of the playlist.
// QueueList is shown in a side panel (QueuePanel, from the player bar) and in
// the full-screen player.

import { useRef, useState } from 'react';
import { Offcanvas } from 'react-bootstrap';
import { Link } from 'react-router';
import CoverArt from '../components/CoverArt';
import { NowPlayingBars } from '../components/tracks/NowPlaying';
import { focusIfLost } from '../lib/focus';
import { formatTime } from '../lib/format';
import { usePlayer, type PlayableTrack } from './context';
import { offerAudioJumpBack, PositionKeeper } from './jumpBack';
import { cleanIconUrl } from './logic';

/** Rows shown at first, and added by "Show more" (a playlist can be very long). */
const PAGE = 60;

function QueueRow({
  track,
  index,
  current = false,
  isPlaying = false,
  onClick,
  onRemove,
}: {
  track: PlayableTrack;
  /** Position in the playlist, shown instead of artwork (a book's chapters all share its cover). */
  index?: number;
  current?: boolean;
  isPlaying?: boolean;
  onClick: () => void;
  onRemove?: () => void;
}) {
  return (
    <li className={`queue-row${current ? ' current' : ''}`} aria-current={current ? 'true' : undefined}>
      <button type="button" onClick={onClick}>
        {index !== undefined ? (
          <span className="track-number text-center flex-shrink-0">{current ? <NowPlayingBars playing={isPlaying} /> : index + 1}</span>
        ) : (
          <CoverArt src={cleanIconUrl(track.icon_url)} kind={track.type} size={40} />
        )}
        <span className="flex-grow-1 min-w-0">
          <span className="track-name d-block">{track.name}</span>
          {track.artist && index === undefined && <span className="track-sub d-block text-truncate">{track.artist}</span>}
        </span>
        <span className="track-time tabular">{formatTime(track.duration)}</span>
      </button>
      {onRemove && (
        <button type="button" className="icon-btn icon-btn-sm" title="Remove from queue" aria-label={`Remove ${track.name} from the queue`} onClick={onRemove}>
          <i className="fas fa-xmark" aria-hidden="true"></i>
        </button>
      )}
    </li>
  );
}

/** `chapters`: list the whole book, with the current chapter marked, rather than only what is left. */
export function QueueList({ chapters = false }: { chapters?: boolean }) {
  const { currentTrack, playlist, queue, queueIndex, upNext, isPlaying, jumpTo, togglePlay, removeFromUpNext, clearUpNext } =
    usePlayer();
  const [limit, setLimit] = useState(PAGE);
  const position = useRef(0);
  const remove = (i: number) => {
    removeFromUpNext(i);
    focusIfLost('.queue-list button');
  };
  if (!currentTrack) return <p className="text-muted p-2">Nothing playing</p>;

  // Picking another chapter of a book offers the way back to where the listener was.
  const goTo = (index: number, list: 'queue' | 'upNext') => {
    const to = (list === 'upNext' ? upNext : queue)[index];
    if (currentTrack.type === 'audiobook') offerAudioJumpBack({ trackId: currentTrack.id, position: position.current }, { trackId: to.id, position: 0 });
    jumpTo(index, list);
  };

  // While a hand-queued track plays, the playlist waits at queueIndex.
  const inQueue = queue[queueIndex]?.id === currentTrack.id;
  const first = chapters ? 0 : queueIndex + 1;
  const last = chapters ? Math.max(limit, queueIndex + 20) : first + limit;
  const rest = queue.slice(first, last);

  return (
    <>
      <PositionKeeper at={position} />
      {!chapters && (
        <>
          <h3 className="queue-heading">Now playing</h3>
          <ul className="queue-list">
            <QueueRow track={currentTrack} current isPlaying={isPlaying} onClick={togglePlay} />
          </ul>
        </>
      )}
      {upNext.length > 0 && (
        <>
          <div className="queue-heading">
            <h3 className="queue-heading p-0 m-0">Next in queue</h3>
            <button type="button" className="btn btn-sm btn-outline-secondary" onClick={clearUpNext}>
              Clear
            </button>
          </div>
          <ul className="queue-list">
            {upNext.map((track, i) => (
              <QueueRow key={`${track.id}-${i}`} track={track} onClick={() => goTo(i, 'upNext')} onRemove={() => remove(i)} />
            ))}
          </ul>
        </>
      )}
      {rest.length > 0 && (
        <>
          {!chapters && (
            <h3 className="queue-heading">
              <span className="text-truncate">
                Next from{' '}
                {playlist ? (
                  <Link className="plain-link" to={`/playlists/${playlist.id}/`}>
                    {playlist.name}
                  </Link>
                ) : (
                  'this playlist'
                )}
              </span>
            </h3>
          )}
          <ul className="queue-list">
            {rest.map((track, i) => {
              const index = first + i;
              const current = inQueue && index === queueIndex;
              return (
                <QueueRow
                  key={`${track.id}-${index}`}
                  track={track}
                  index={track.type === 'audiobook' ? index : undefined}
                  current={current}
                  isPlaying={isPlaying}
                  onClick={() => (current ? togglePlay() : goTo(index, 'queue'))}
                />
              );
            })}
          </ul>
          {last < queue.length && (
            <button type="button" className="btn btn-sm btn-secondary mx-2 mb-3" onClick={() => setLimit(limit + PAGE)}>
              Show more
            </button>
          )}
        </>
      )}
      {!chapters && !rest.length && !upNext.length && (
        <p className="text-muted px-2">
          Queue is empty
        </p>
      )}
    </>
  );
}

export default function QueuePanel({ show, onHide }: { show: boolean; onHide: () => void }) {
  return (
    <Offcanvas show={show} onHide={onHide} placement="end" className="queue-panel" aria-labelledby="queue-title">
      <Offcanvas.Header closeButton>
        <Offcanvas.Title as="h2" className="fs-5" id="queue-title">
          Queue
        </Offcanvas.Title>
      </Offcanvas.Header>
      <Offcanvas.Body className="px-2 pt-0">
        <QueueList />
      </Offcanvas.Body>
    </Offcanvas>
  );
}
