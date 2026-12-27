// How far into a whole audiobook the listener is, and their friends with them.

import type { BookPlace, PlaylistRef, Track } from '../../api/types';
import { formatLong } from '../../lib/format';
import { useOwnPlayer, useOwnPlayerTime } from '../../player/context';
import { isFinished } from '../../player/logic';
import { Meter } from '../PageParts';
import FriendMarkers, { useFriendPlaces } from './FriendMarkers';

interface Place {
  index: number;
  position: number;
}

interface Props {
  playlist: PlaylistRef;
  items: Track[];
  resumeAt: number | null;
  positionOf: (track: Track) => number;
  /** Changes when the book may be shared with others than before, or the friends in it shown or hidden. */
  version: number;
  onJump: (place: BookPlace) => void;
}

export default function BookProgress({ playlist, items, resumeAt, positionOf, version, onJump }: Props) {
  const { currentTrack, ended } = useOwnPlayer();
  const friends = useFriendPlaces(playlist.id, version);
  const view = { items, name: playlist.name, friends, onJump };
  const live = currentTrack && !ended ? items.findIndex((t) => t.id === currentTrack.id) : -1;
  if (live >= 0) return <LiveView {...view} index={live} />;
  if (resumeAt !== null) return <View {...view} place={{ index: resumeAt, position: positionOf(items[resumeAt]) }} />;
  const last = items.at(-1);
  const finished = !!last && !!(last.last_played || last.id === currentTrack?.id) && isFinished(positionOf(last), last.duration);
  return <View {...view} place={finished ? 'finished' : null} />;
}

interface ViewProps {
  items: Track[];
  name: string;
  friends: BookPlace[];
  onJump: (place: BookPlace) => void;
}

/** Follows playback, so only this re-renders as it goes. */
function LiveView({ index, ...props }: ViewProps & { index: number }) {
  return <View {...props} place={{ index, position: useOwnPlayerTime().position }} />;
}

/** `place`: null when they haven't started, which only shows next to friends who have. */
function View({ items, name, friends, onJump, place }: ViewProps & { place: Place | 'finished' | null }) {
  const sum = (list: Track[]) => list.reduce((total, t) => total + (t.duration || 0), 0);
  const total = sum(items);
  const finished = place === 'finished';
  let done = finished ? total : place ? sum(items.slice(0, place.index)) + place.position : 0;
  if (done < 5) done = 0;
  if (total <= 0 || (!done && !friends.length)) return null;
  return (
    <div className="book-progress">
      {finished ? (
        <div>
          <i className="fas fa-check me-1" aria-hidden="true"></i>Finished
        </div>
      ) : (
        <div className="d-flex justify-content-between gap-3">
          <span>{done && place ? `Segment ${place.index + 1} of ${items.length}` : 'Not started'}</span>
          <span>{done ? `${formatLong(total - done)} left` : formatLong(total)}</span>
        </div>
      )}
      {(!finished || friends.length > 0) && (
        <div className={friends.length ? 'marked-meter' : 'mt-1'}>
          <Meter fraction={done / total} label={`Progress in ${name}`} />
          {friends.length > 0 && <FriendMarkers places={friends} aheadOf={(p) => p.elapsed - done} onJump={onJump} />}
        </div>
      )}
    </div>
  );
}
