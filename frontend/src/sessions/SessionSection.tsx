// The part of the Friends page about shared sessions: start one, invite friends
// to it and end it, or join, leave and rejoin a friend's. The players link to it.

import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import type { HostedSession, Person, SessionInvitation, SessionMember } from '../api/types';
import Avatar from '../components/Avatar';
import FriendPicker from '../components/FriendPicker';
import { useFriends } from '../friends/FriendsContext';
import { focusIfLost } from '../lib/focus';
import { SESSION_HASH, useGuest, useSharedSessions, type Guest } from './context';

const HEADING = `${SESSION_HASH} h2`;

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
function InvitationList({ invitations }: { invitations: SessionInvitation[] }) {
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
      <p>Ends when you close the app.</p>
      {friends.length > 0 ? (
        <FriendPicker friends={friends.filter((f) => !isIn(f))} onPick={(f) => void invite(f)} allPicked="All your friends are invited" />
      ) : (
        <p>Add a friend to invite them.</p>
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
                onClick={() => void remove(m).then(() => focusIfLost(HEADING))}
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

/** Not there while there is nobody to listen with. */
export default function SessionSection() {
  const { hosting, hostingElsewhere, invitations, start, end } = useSharedSessions();
  const guest = useGuest();
  const { info } = useFriends();
  const friends = info?.friends ?? [];
  const [busy, setBusy] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const run = (action: () => Promise<void>) => {
    setBusy(true);
    void action().finally(() => setBusy(false));
  };

  // The button that was pressed here went away with what the section showed.
  const pressed = useRef(false);
  const state = guest ? 'guest' : hosting ? 'hosting' : hostingElsewhere ? 'elsewhere' : 'none';
  const shownState = useRef(state);
  useEffect(() => {
    if (shownState.current === state) return;
    shownState.current = state;
    if (pressed.current) focusIfLost(HEADING);
    pressed.current = false;
  }, [state]);

  // Whoever comes from a player is led here each time, but not later on when
  // they are already doing something else on the page.
  const isShown = state !== 'none' || invitations.length > 0 || friends.length > 0;
  const { hash, key } = useLocation();
  const isLoaded = info !== null;
  const ledFor = useRef<string | null>(null);
  useEffect(() => {
    if (hash !== SESSION_HASH || ledFor.current === key || (!isShown && !isLoaded)) return;
    ledFor.current = key;
    if (!isShown || document.activeElement?.matches('input, textarea')) return;
    headingRef.current?.scrollIntoView?.({ block: 'start' });
    headingRef.current?.focus({ preventScroll: true });
  }, [isShown, isLoaded, hash, key]);

  if (!isShown) return null;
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
        {invitations.length > 0 && <InvitationList invitations={invitations} />}
        {hostingElsewhere ? (
          <div className={invitations.length ? 'mt-3' : undefined}>
            <p>Your session is open in another tab or on another device.</p>
            {endButton}
          </div>
        ) : (
          friends.length > 0 && (
            <div className={invitations.length ? 'mt-3' : undefined}>
              <p>Friends you invite hear what you play.</p>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run(start)}>
                Start a session
              </button>
            </div>
          )
        )}
      </>
    );
  }

  return (
    <section className="section session-section" id={SESSION_HASH.slice(1)} aria-labelledby="session-heading" onClickCapture={() => (pressed.current = true)}>
      <div className="section-head">
        <h2 id="session-heading" ref={headingRef} tabIndex={-1}>
          {guest ? `${guest.host.username}'s session` : hosting ? 'Your shared session' : 'Listen together'}
        </h2>
      </div>
      {body}
    </section>
  );
}
