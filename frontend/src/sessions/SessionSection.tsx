// The part of the Friends page about shared sessions: start one, invite friends
// to it and end it, or join, leave and rejoin a friend's.

import { useEffect, useRef, useState } from 'react';
import { Dropdown } from 'react-bootstrap';
import type { HostedSession, Person, SessionInvitation, SessionMember } from '../api/types';
import Avatar from '../components/Avatar';
import FriendPicker from '../components/FriendPicker';
import { useFriends } from '../friends/FriendsContext';
import { focusIfLost } from '../lib/focus';
import { MENU_POPPER } from '../lib/menu';
import { useGuest, useSharedSessions, type Guest } from './context';

const HEADING = '#session-heading';

const STATUS: Record<SessionMember['status'], string> = { invited: 'Invited', listening: 'Listening', left: 'Left' };

function PersonItem({ person, sub, children }: { person: Person; sub?: string; children?: React.ReactNode }) {
  return (
    <li className="person-row">
      <Avatar name={person.username} url={person.avatar_url} color={person.avatar_color} size={36} />
      <span className="flex-grow-1 min-w-0">
        <span className="d-block text-break">{person.username}</span>
        {sub && <span className="person-sub d-block">{sub}</span>}
      </span>
      {children}
    </li>
  );
}

/** What a guest may do, and a way to take them out. `label` says whose it is. */
function RoleMenu({ canControl, label, onChange, onRemove }: { canControl: boolean; label: string; onChange(canControl: boolean): void; onRemove?(): void }) {
  const text = (can: boolean) => (can ? 'Can control' : 'Can listen');
  return (
    <Dropdown align="end" className="flex-shrink-0">
      <Dropdown.Toggle as="button" type="button" className="role-btn" bsPrefix="role-menu" aria-label={`${label}: ${text(canControl)}`}>
        {text(canControl)}
        <i className="fas fa-chevron-down" aria-hidden="true"></i>
      </Dropdown.Toggle>
      <Dropdown.Menu popperConfig={MENU_POPPER}>
        {[false, true].map((can) => (
          <Dropdown.Item key={String(can)} as="button" type="button" aria-current={can === canControl ? 'true' : undefined} onClick={() => can !== canControl && onChange(can)}>
            <i className={`fas fa-check${can === canControl ? '' : ' invisible'}`} aria-hidden="true"></i>
            {text(can)}
          </Dropdown.Item>
        ))}
        {onRemove && (
          <>
            <Dropdown.Divider />
            <Dropdown.Item as="button" type="button" className="text-danger" onClick={onRemove}>
              <i className="fas fa-xmark" aria-hidden="true"></i>Remove
            </Dropdown.Item>
          </>
        )}
      </Dropdown.Menu>
    </Dropdown>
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
  const { invite, allowControl, remove } = useSharedSessions();
  /** For whom is invited next. */
  const [canControl, setCanControl] = useState(false);
  const friends = useFriends().info?.friends ?? [];
  const { members } = session;
  /** Those who left can be asked again. */
  const isIn = (friend: Person) => members.some((m) => m.id === friend.id && m.status !== 'left');
  return (
    <>
      <p>Ends when you close the app.</p>
      {friends.length > 0 ? (
        <div className="invite-row">
          <FriendPicker friends={friends.filter((f) => !isIn(f))} onPick={(f) => void invite(f, canControl)} allPicked="All your friends are invited" />
          <RoleMenu canControl={canControl} label="New guests" onChange={setCanControl} />
        </div>
      ) : (
        <p>Add a friend to invite them.</p>
      )}
      {members.length > 0 && (
        <ul className="people mt-3" aria-label="Invited friends">
          {members.map((m) => (
            <PersonItem key={m.id} person={m} sub={STATUS[m.status]}>
              <RoleMenu
                canControl={m.can_control}
                label={m.username}
                onChange={(can) => void allowControl(m, can)}
                onRemove={() => void remove(m).then(() => focusIfLost(HEADING))}
              />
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

  if (state === 'none' && !invitations.length && !friends.length) return null;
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
    <section className="section" aria-labelledby="session-heading" onClickCapture={() => (pressed.current = true)}>
      <div className="section-head">
        <h2 id="session-heading" tabIndex={-1}>
          {guest ? `${guest.host.username}'s session` : hosting ? 'Your shared session' : 'Listen together'}
        </h2>
      </div>
      {body}
    </section>
  );
}
