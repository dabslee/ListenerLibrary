// Friends: add one by username, answer requests, see what friends are
// listening to, and the playlists they shared.

import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ApiError, ignoreGone } from '../api/client';
import { acceptFriendRequest, askFriend, dropFriendRequest, endFriendship, listPlaylistsPage } from '../api/endpoints';
import type { Friend, Person, PlaylistSummary } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { useAppModals } from '../components/AppModals';
import Avatar from '../components/Avatar';
import ConfirmModal from '../components/ConfirmModal';
import CoverArt from '../components/CoverArt';
import FieldErrors, { errorProps } from '../components/FieldErrors';
import { PlaylistCard } from '../components/MediaCards';
import { EmptyState, ErrorAlert, RowsSkeleton } from '../components/PageParts';
import { useToast } from '../components/Toasts';
import { useFriends } from '../friends/FriendsContext';
import { focusIfLost } from '../lib/focus';
import { recheckSavedTracks } from '../offline';
import { usePlayerActions } from '../player/context';
import { InvitationList } from '../sessions/SessionModal';
import { useGuest, useSharedSessions } from '../sessions/context';

const SHARED_LIMIT = 12;

function AddFriend() {
  const { refresh } = useFriends();
  const toast = useToast();
  const [username, setUsername] = useState('');
  const [errors, setErrors] = useState<string[]>();
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !username.trim()) return;
    setBusy(true);
    setErrors(undefined);
    try {
      const res = await askFriend(username);
      setUsername('');
      toast(res.status === 'accepted' ? `You and ${res.username} are now friends.` : `Friend request sent to ${res.username}.`, 'success');
      await refresh();
    } catch (err) {
      setErrors(err instanceof ApiError ? err.allMessages : ["Couldn't send the request."]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="mb-4" onSubmit={(e) => void submit(e)}>
      <label htmlFor="friend-username" className="form-label">
        Add a friend
      </label>
      <div className="d-flex gap-2">
        <input
          id="friend-username"
          type="text"
          className={`form-control${errors ? ' is-invalid' : ''}`}
          placeholder="Username"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={150}
          value={username}
          onChange={(e) => {
            setUsername(e.target.value);
            setErrors(undefined);
          }}
          {...errorProps('friend-username', errors)}
        />
        <button type="submit" className="btn btn-primary flex-shrink-0" disabled={busy || !username.trim()}>
          Send request
        </button>
      </div>
      <FieldErrors id="friend-username" messages={errors} />
    </form>
  );
}

function PersonRow({ person, children, actions }: { person: Person; children?: ReactNode; actions: ReactNode }) {
  return (
    <li className="person-row">
      <Avatar name={person.username} url={person.avatar_url} color={person.avatar_color} size={44} />
      <div className="flex-grow-1 min-w-0">
        <div className="fw-semibold text-break">{person.username}</div>
        {children}
      </div>
      {actions}
    </li>
  );
}

/** `stale`: the server can't be reached, so what they listen to isn't known. */
function Activity({ friend, stale }: { friend: Friend; stale: boolean }) {
  if (stale) return null;
  if (friend.status === 'private') return <div className="person-sub">Private</div>;
  const { listening } = friend;
  if (!listening) return <div className="person-sub">Not listening</div>;
  const about = listening.book ?? listening.artist;
  const what = [listening.name, about].filter(Boolean).join(' · ');
  return (
    <div className="person-sub is-listening" title={what}>
      <i className="fas fa-headphones" aria-hidden="true"></i>
      <span className="visually-hidden">Listening to </span>
      {listening.playlist_id !== null ? (
        <Link className="plain-link" to={`/playlists/${listening.playlist_id}/`}>
          {what}
        </Link>
      ) : (
        what
      )}
    </div>
  );
}

function SharedPlaylists({ friendIds }: { friendIds: string }) {
  const [playlists, setPlaylists] = useState<PlaylistSummary[]>([]);
  const [count, setCount] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    listPlaylistsPage({ owner: 'shared', sort: 'last_shared', per_page: SHARED_LIMIT }, { signal: controller.signal })
      .then((res) => {
        setPlaylists(res.results);
        setCount(res.count);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [friendIds]);

  if (!playlists.length) return null;
  return (
    <section className="section">
      <div className="section-head">
        <h2>Shared with you</h2>
        {count > playlists.length && (
          <Link to="/playlists/?owner=shared" aria-label="Show all: Shared with you">
            Show all
          </Link>
        )}
      </div>
      <div className="shelf">
        {playlists.map((p) => (
          <PlaylistCard key={p.id} playlist={p} />
        ))}
      </div>
    </section>
  );
}

/** The sessions of friends, and the way to the user's own. */
function SharedSessions() {
  const { openSession } = useAppModals();
  const { hosting, hostingElsewhere, invitations } = useSharedSessions();
  const guest = useGuest();
  return (
    <section className="section">
      <div className="section-head">
        <h2>Listen together</h2>
        {!guest && (
          <button type="button" className="btn btn-sm btn-secondary" onClick={openSession}>
            {hosting || hostingElsewhere ? 'Your shared session' : 'Start a shared session'}
          </button>
        )}
      </div>
      {invitations.length > 0 ? (
        <InvitationList invitations={invitations} />
      ) : (
        <p className="text-muted mb-0">{hosting ? 'Your shared session is on.' : 'Friends you invite to a shared session hear what you play.'}</p>
      )}
    </section>
  );
}

function PeopleSection({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="section">
      <div className="section-head">
        <h2 id={id}>{title}</h2>
      </div>
      <ul className="people" aria-labelledby={id}>
        {children}
      </ul>
    </section>
  );
}

export default function FriendsPage() {
  const { user } = useAuth();
  const { info, failed, refresh } = useFriends();
  const { recheckAccess } = usePlayerActions();
  const toast = useToast();
  /** Ids of the requests being answered. */
  const [busy, setBusy] = useState<ReadonlySet<number>>(new Set());
  const [toRemove, setToRemove] = useState<Friend | null>(null);
  // Its name stays while the dialog fades out.
  const [removed, setRemoved] = useState('');
  const [removing, setRemoving] = useState(false);
  // Answering a request or removing a friend takes away the button that had
  // the focus, once the new list is on the page.
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    if (changes) focusIfLost('main');
  }, [changes]);

  const answer = async (id: number, request: () => Promise<unknown>, done: string) => {
    if (busy.has(id)) return;
    setBusy((ids) => new Set(ids).add(id));
    try {
      await request();
      toast(done, 'success');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Couldn't reach the server.", 'error');
    }
    // Also after an error: the request may be gone.
    await refresh();
    setBusy((ids) => new Set([...ids].filter((other) => other !== id)));
    setChanges((n) => n + 1);
  };

  const remove = async () => {
    if (!toRemove) return;
    setRemoving(true);
    try {
      await endFriendship(toRemove.id).catch(ignoreGone);
      toast(`${toRemove.username} is no longer your friend.`, 'success');
      setToRemove(null);
      recheckSavedTracks();
      void recheckAccess();
      await refresh();
      setChanges((n) => n + 1);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Couldn't remove your friend.", 'error');
    } finally {
      setRemoving(false);
    }
  };

  let body;
  if (!info) {
    body = failed ? <ErrorAlert message="Couldn't load your friends." onRetry={() => void refresh()} /> : <RowsSkeleton rows={4} />;
  } else {
    body = (
      <>
        {info.incoming.length > 0 && (
          <PeopleSection title="Friend requests">
            {info.incoming.map((r) => (
              <PersonRow
                key={r.id}
                person={r.user}
                actions={
                  <div className="d-flex gap-2 flex-shrink-0">
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      aria-label={`Accept ${r.user.username}`}
                      disabled={busy.has(r.id)}
                      onClick={() => void answer(r.id, () => acceptFriendRequest(r.id), `You and ${r.user.username} are now friends.`)}
                    >
                      Accept
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-secondary"
                      aria-label={`Decline ${r.user.username}`}
                      disabled={busy.has(r.id)}
                      onClick={() => void answer(r.id, () => dropFriendRequest(r.id), 'Request declined.')}
                    >
                      Decline
                    </button>
                  </div>
                }
              />
            ))}
          </PeopleSection>
        )}

        {info.friends.length > 0 && <SharedSessions />}

        {info.friends.length > 0 ? (
          <PeopleSection title="Your friends">
            {info.friends.map((f) => (
              <PersonRow
                key={f.id}
                person={f}
                actions={
                  <>
                    {f.listening && !failed && <CoverArt src={f.listening.image_url} kind={f.listening.type} size={44} />}
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`Remove ${f.username}`}
                      title="Remove friend"
                      onClick={() => {
                        setRemoved(f.username);
                        setToRemove(f);
                      }}
                    >
                      <i className="fas fa-user-minus" aria-hidden="true"></i>
                    </button>
                  </>
                }
              >
                <Activity friend={f} stale={failed} />
              </PersonRow>
            ))}
          </PeopleSection>
        ) : (
          !info.incoming.length &&
          !info.outgoing.length && (
            <EmptyState icon="fa-user-group" title="No friends yet">
              Friends can share playlists and see what each other is listening to.
            </EmptyState>
          )
        )}

        {info.outgoing.length > 0 && (
          <PeopleSection title="Sent requests">
            {info.outgoing.map((r) => (
              <PersonRow
                key={r.id}
                person={r.user}
                actions={
                  <button
                    type="button"
                    className="btn btn-sm btn-secondary flex-shrink-0"
                    aria-label={`Cancel the request to ${r.user.username}`}
                    disabled={busy.has(r.id)}
                    onClick={() => void answer(r.id, () => dropFriendRequest(r.id), 'Request canceled.')}
                  >
                    Cancel
                  </button>
                }
              />
            ))}
          </PeopleSection>
        )}
      </>
    );
  }

  return (
    <>
      <div className="page-narrow">
        <div className="page-head">
          <h1>Friends</h1>
        </div>
        <AddFriend />
        {body}
        <p className="text-muted small mb-4">
          {user?.share_listening === false ? 'Your listening is private.' : "Your friends can see what you're listening to."}{' '}
          <Link to="/profile/">Settings</Link>
        </p>
      </div>
      <SharedPlaylists friendIds={info?.friends.map((f) => f.id).join() ?? ''} />

      <ConfirmModal
        show={toRemove !== null}
        title="Remove friend"
        confirmLabel="Remove"
        busy={removing}
        onConfirm={() => void remove()}
        onHide={() => setToRemove(null)}
        onExited={() => focusIfLost('main')}
      >
        Remove <strong>{removed}</strong>? Playlists you shared with each other will no longer be shared.
      </ConfirmModal>
    </>
  );
}
