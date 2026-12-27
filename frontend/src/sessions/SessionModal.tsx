// The shared session dialog: start one, invite friends to it and end it, or
// join, leave and rejoin a friend's.

import { useEffect, useState } from 'react';
import { Modal } from 'react-bootstrap';
import { Link } from 'react-router';
import type { HostedSession, Person, SessionInvitation, SessionMember } from '../api/types';
import Avatar from '../components/Avatar';
import FriendPicker from '../components/FriendPicker';
import { useFriends } from '../friends/FriendsContext';
import { focusIfLost } from '../lib/focus';
import { useGuest, useSharedSessions, type Guest } from './context';

const STATUS: Record<SessionMember['status'], string> = { invited: 'Invited', listening: 'Listening', left: 'Left' };

function PersonItem({ person, children }: { person: Person; children?: React.ReactNode }) {
  return (
    <li className="person-row">
      <Avatar name={person.username} url={person.avatar_url} color={person.avatar_color} size={36} />
      <span className="flex-grow-1 min-w-0 text-break">{person.username}</span>
      {children}
    </li>
  );
}

/** The sessions of friends, to join. */
export function InvitationList({ invitations }: { invitations: SessionInvitation[] }) {
  const { join } = useSharedSessions();
  const guest = useGuest();
  const [busy, setBusy] = useState(false);
  return (
    <ul className="people">
      {invitations.map((invitation) => (
        <PersonItem key={invitation.id} person={invitation.host}>
          {guest?.sessionId === invitation.id ? (
            <button type="button" className="btn btn-sm btn-secondary flex-shrink-0" onClick={guest.leave}>
              Leave
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-sm btn-primary flex-shrink-0"
              aria-label={`${invitation.has_joined ? 'Rejoin' : 'Join'} ${invitation.host.username}'s session`}
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void join(invitation).finally(() => setBusy(false));
              }}
            >
              {invitation.has_joined ? 'Rejoin' : 'Join'}
            </button>
          )}
        </PersonItem>
      ))}
    </ul>
  );
}

function Hosting({ session, end }: { session: HostedSession; end: React.ReactNode }) {
  const { invite, remove } = useSharedSessions();
  const friends = useFriends().info?.friends ?? [];
  const { members } = session;
  /** Those who left can be asked again. */
  const isIn = (friend: Person) => members.some((m) => m.id === friend.id && m.status !== 'left');
  return (
    <>
      <p>Whoever joins hears what you play here and sees what comes next. The session ends when you close the app.</p>
      {friends.length > 0 ? (
        <FriendPicker friends={friends.filter((f) => !isIn(f))} onPick={(f) => void invite(f)} allPicked="All your friends are invited" />
      ) : (
        <NoFriends />
      )}
      {members.length > 0 && (
        <ul className="people mt-3" aria-label="Invited friends">
          {members.map((m) => (
            <PersonItem key={m.id} person={m}>
              <span className="person-sub">{STATUS[m.status]}</span>
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                aria-label={`Remove ${m.username}`}
                title="Remove from the session"
                onClick={() => void remove(m).then(() => focusIfLost('.modal'))}
              >
                <i className="fas fa-xmark" aria-hidden="true"></i>
              </button>
            </PersonItem>
          ))}
        </ul>
      )}
      <div className="mt-3">{end}</div>
    </>
  );
}

function Listening({ guest }: { guest: Guest }) {
  return (
    <>
      <p>You hear what {guest.host.username} plays. You can leave and come back for as long as the session is open.</p>
      <ul className="people">
        <PersonItem person={guest.host}>
          <span className="person-sub">Host</span>
        </PersonItem>
        {guest.listeners.map((p) => (
          <PersonItem key={p.id} person={p}>
            <span className="person-sub">Listening</span>
          </PersonItem>
        ))}
      </ul>
      <button type="button" className="btn btn-outline-danger mt-3" onClick={guest.leave}>
        Leave session
      </button>
    </>
  );
}

const NoFriends = () => (
  <p>
    You can listen together with friends. <Link to="/friends/">Add a friend</Link>
  </p>
);

export default function SessionModal({ show, onHide }: { show: boolean; onHide: () => void }) {
  const { hosting, hostingElsewhere, invitations, start, end } = useSharedSessions();
  const guest = useGuest();
  const { info } = useFriends();
  const [busy, setBusy] = useState(false);
  const run = (action: () => Promise<void>) => {
    setBusy(true);
    void action().finally(() => setBusy(false));
  };

  // The button that was pressed went away with what the dialog showed.
  const state = guest ? 'guest' : hosting ? 'hosting' : hostingElsewhere ? 'elsewhere' : 'none';
  useEffect(() => {
    if (show) focusIfLost('.modal');
  }, [show, state]);

  const endButton = (
    <button type="button" className="btn btn-outline-danger" disabled={busy} onClick={() => run(end)}>
      End session
    </button>
  );
  let body;
  if (guest) body = <Listening guest={guest} />;
  else if (hosting) body = <Hosting session={hosting} end={endButton} />;
  else {
    body = (
      <>
        {invitations.length > 0 && (
          <div className="mb-4">
            <h6>Friends' sessions</h6>
            <InvitationList invitations={invitations} />
          </div>
        )}
        {hostingElsewhere ? (
          <>
            <p>Your session is open in another tab or on another device.</p>
            {endButton}
          </>
        ) : info?.friends.length === 0 ? (
          <NoFriends />
        ) : (
          <>
            <p>Friends you invite hear what you play, as you play it.</p>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run(start)}>
              Start a session
            </button>
          </>
        )}
      </>
    );
  }

  return (
    <Modal show={show} onHide={onHide} centered scrollable aria-labelledby="session-modal-label">
      <Modal.Header closeButton>
        <Modal.Title as="h5" id="session-modal-label">
          {guest ? `${guest.host.username}'s session` : 'Shared session'}
        </Modal.Title>
      </Modal.Header>
      <Modal.Body className={state === 'hosting' ? 'share-body' : undefined}>{body}</Modal.Body>
    </Modal>
  );
}
