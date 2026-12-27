// Who can open a playlist, for its owner: find friends by name and pick them,
// and see (and end) whose access there is. Each change is saved at once.

import { useEffect, useRef, useState } from 'react';
import { Modal } from 'react-bootstrap';
import { Link } from 'react-router';
import { ApiError } from '../../api/client';
import { getPlaylistShares, sharePlaylist, unsharePlaylist } from '../../api/endpoints';
import type { PlaylistRef, SharePerson } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { focusIfLost } from '../../lib/focus';
import Avatar from '../Avatar';
import FriendPicker from '../FriendPicker';
import { ErrorAlert } from '../PageParts';
import { useToast } from '../Toasts';

interface Props {
  /** The playlist to share; null hides the dialog. */
  playlist: PlaylistRef | null;
  onHide(): void;
  onExited?(): void;
}

export default function ShareModal({ playlist, onHide, onExited }: Props) {
  const { user } = useAuth();
  const toast = useToast();
  const id = playlist?.id;
  /** null until loaded. */
  const [people, setPeople] = useState<SharePerson[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  /** Whose access is being saved, and what it should be in the end. */
  const wanted = useRef(new Map<number, boolean>());
  const [said, setSaid] = useState('');
  const [removals, setRemovals] = useState(0);

  useEffect(() => {
    if (id === undefined) return;
    const controller = new AbortController();
    setFailed(false);
    setPeople(null);
    setSaid('');
    getPlaylistShares(id, { signal: controller.signal })
      .then((res) => setPeople(res.people))
      .catch(() => !controller.signal.aborted && setFailed(true));
    return () => controller.abort();
  }, [id, attempt]);

  // The button that was pressed went away with its row.
  useEffect(() => {
    if (removals) focusIfLost('#share-access-label');
  }, [removals]);

  const setAccess = async (person: SharePerson, has_access: boolean) => {
    if (id === undefined) return;
    const show = (access: boolean) =>
      setPeople((all) => all && all.map((p) => (p.id === person.id ? { ...p, has_access: access } : p)));
    show(has_access);
    if (!has_access) setRemovals((n) => n + 1);
    // Changed again before the last change was saved: that goes on with this one.
    const saving = wanted.current.has(person.id);
    wanted.current.set(person.id, has_access);
    if (saving) return;
    let saved = !has_access;
    try {
      while (wanted.current.get(person.id) !== saved) {
        const next = !saved;
        await (next ? sharePlaylist : unsharePlaylist)(id, person.id);
        saved = next;
      }
      setSaid(saved ? `Shared with ${person.username}.` : `No longer shared with ${person.username}.`);
    } catch (err) {
      show(saved);
      toast(err instanceof ApiError ? err.message : "Couldn't reach the server.", 'error');
    } finally {
      wanted.current.delete(person.id);
    }
  };

  let body;
  if (failed) {
    body = <ErrorAlert message="Couldn't load who has access." onRetry={() => setAttempt((n) => n + 1)} />;
  } else if (!people) {
    body = <p className="text-muted mb-0">Loading…</p>;
  } else {
    body = (
      <>
        {people.some((p) => p.is_friend) ? (
          <FriendPicker key={id} friends={people.filter((p) => p.is_friend && !p.has_access)} onPick={(p) => void setAccess(p, true)} allPicked="Shared with all your friends" />
        ) : (
          <p>
            You can share playlists with friends. <Link to="/friends/">Add a friend</Link>
          </p>
        )}
        <h6 id="share-access-label" className="mt-4 mb-1" tabIndex={-1}>
          People with access
        </h6>
        <ul className="people" aria-labelledby="share-access-label">
          {user && (
            <li className="person-row">
              <Avatar name={user.username} url={user.avatar_url} color={user.avatar_color} size={36} />
              <span className="flex-grow-1 min-w-0 text-break">{user.username} (you)</span>
              <span className="person-sub">Owner</span>
            </li>
          )}
          {people
            .filter((p) => p.has_access)
            .map((p) => (
              <li key={p.id} className="person-row">
                <Avatar name={p.username} url={p.avatar_url} color={p.avatar_color} size={36} />
                <span className="flex-grow-1 min-w-0">
                  <span className="d-block text-break">{p.username}</span>
                  {!p.is_friend && <span className="person-sub">Not a friend</span>}
                </span>
                <span className="person-sub">Can play</span>
                <button
                  type="button"
                  className="icon-btn icon-btn-sm"
                  aria-label={`Stop sharing with ${p.username}`}
                  title="Stop sharing"
                  onClick={() => void setAccess(p, false)}
                >
                  <i className="fas fa-xmark" aria-hidden="true"></i>
                </button>
              </li>
            ))}
        </ul>
        <div className="visually-hidden" role="status">
          {said}
        </div>
      </>
    );
  }

  return (
    <Modal show={playlist !== null} onHide={onHide} onExited={onExited} centered scrollable aria-labelledby="share-modal-label">
      <Modal.Header closeButton>
        <Modal.Title as="h5" id="share-modal-label">
          Share playlist
        </Modal.Title>
      </Modal.Header>
      <Modal.Body className="share-body">{body}</Modal.Body>
    </Modal>
  );
}
