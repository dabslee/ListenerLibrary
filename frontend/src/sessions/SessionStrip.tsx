// Says that what plays is shared, and with whom: a strip on both players, and
// a line in the e-reader's controls, which have no room for more.

import { Link } from 'react-router';
import type { Person } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import Avatar from '../components/Avatar';
import { usePlayer } from '../player/context';
import { useGuest, useSharedSessions } from './context';

/** As many pictures as there is room for next to the names. */
const FACES = 3;

function names(people: Person[]): string {
  const [first, second] = people;
  if (people.length === 1) return first.username;
  return `${first.username} and ${people.length === 2 ? second.username : `${people.length - 1} others`}`;
}

/** Null outside a session. `people` are the others in it, the host first. */
function useSessionText(): { text: string; people: Person[] } | null {
  const guest = useGuest();
  const { hosting } = useSharedSessions();
  const hasTrack = usePlayer().currentTrack !== null;
  if (guest) {
    const people = [guest.host, ...guest.listeners];
    const text = guest.failed
      ? "This track can't be played here"
      : !hasTrack
        ? `${guest.host.username} isn't playing anything`
        : `${guest.isPlaying ? 'Listening' : 'Paused ·'} with ${names(people)}`;
    return { text, people };
  }
  if (!hosting) return null;
  const people = hosting.members.filter((m) => m.status === 'listening');
  const invited = hosting.members.filter((m) => m.status === 'invited');
  const text = people.length ? `Sharing with ${names(people)}` : invited.length ? `Waiting for ${names(invited)}` : 'Nobody else is listening';
  return { text, people };
}

export default function SessionStrip() {
  const session = useSessionText();
  return session && <Strip {...session} />;
}

function Strip({ text, people }: { text: string; people: Person[] }) {
  const guest = useGuest();
  const { user } = useAuth();
  // The host comes first.
  const faces = user ? (guest ? [people[0], user, ...people.slice(1)] : [user, ...people]) : people;
  return (
    <div className="session-strip" role="group" aria-label="Shared session">
      <span className="session-faces">
        {faces.slice(0, FACES).map((p) => (
          <Avatar key={p.id} name={p.username} url={p.avatar_url} color={p.avatar_color} size={24} />
        ))}
      </span>
      <span className="session-strip-text">{text}</span>
      {guest ? (
        <button type="button" className="session-strip-btn" aria-label="Leave the shared session" onClick={guest.leave}>
          Leave
        </button>
      ) : (
        <Link className="session-strip-btn" to="/friends/" aria-label="Manage the shared session">
          Manage
        </Link>
      )}
    </div>
  );
}

export function SessionNote() {
  const session = useSessionText();
  if (!session) return null;
  return (
    <div className="session-note text-truncate">
      <i className="fas fa-headphones me-1" aria-hidden="true"></i> {session.text}
    </div>
  );
}
