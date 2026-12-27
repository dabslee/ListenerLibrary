// Who can open a playlist, for its owner: find friends by name and pick them,
// and see (and end) whose access there is. For an audiobook, everyone who can
// open it can choose here whether they see where their friends are in it. Each
// change is saved at once.

import { useEffect, useRef, useState } from 'react';
import { Modal } from 'react-bootstrap';
import { Link } from 'react-router';
import { ApiError } from '../../api/client';
import { getPlaylistFriends, getPlaylistShares, sharePlaylist, showPlaylistFriends, unsharePlaylist } from '../../api/endpoints';
import type { PlaylistRef, PlaylistSummary, SharePerson } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { focusIfLost } from '../../lib/focus';
import Avatar from '../Avatar';
import FriendPicker from '../FriendPicker';
import { ErrorAlert } from '../PageParts';
import { useToast } from '../Toasts';

interface Props {
  /** The playlist to share; null hides the dialog. */
  playlist: PlaylistRef | null;
  isBook: boolean;
  /** Of a playlist that is someone else's. */
  owner?: Pick<PlaylistSummary, 'owner_username' | 'owner_avatar_url' | 'owner_avatar_color'>;
  onHide(): void;
  onExited?(): void;
}

export default function ShareModal({ playlist, isBook, owner, onHide, onExited }: Props) {
  /** Still there while the dialog fades out. */
  const [last, setLast] = useState(playlist);
  if (playlist && playlist !== last) setLast(playlist);
  return (
    <Modal show={playlist !== null} onHide={onHide} onExited={onExited} centered scrollable aria-labelledby="share-modal-label">
      <Modal.Header closeButton>
        <Modal.Title as="h5" id="share-modal-label">
          {owner ? 'Sharing' : 'Share playlist'}
        </Modal.Title>
      </Modal.Header>
      <Modal.Body className={owner ? undefined : 'share-body'}>
        {owner ? (
          <div className="person-row">
            <Avatar name={owner.owner_username} url={owner.owner_avatar_url} color={owner.owner_avatar_color} size={36} />
            <span className="flex-grow-1 min-w-0 text-break">{owner.owner_username}</span>
            <span className="person-sub">Owner</span>
          </div>
        ) : (
          <Access playlist={playlist} />
        )}
        {isBook && last && <PositionsSwitch key={last.id} playlistId={last.id} />}
      </Modal.Body>
    </Modal>
  );
}

/** Whether the user sees their friends on the progress bars of this audiobook. */
function PositionsSwitch({ playlistId }: { playlistId: number }) {
  const toast = useToast();
  /** null until loaded. */
  const [shown, setShown] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    getPlaylistFriends(playlistId, { signal: controller.signal })
      .then((res) => setShown(res.shown))
      .catch(() => !controller.signal.aborted && setFailed(true));
    return () => controller.abort();
  }, [playlistId]);

  const change = async (next: boolean) => {
    if (busy) return;
    setBusy(true);
    setShown(next);
    try {
      await showPlaylistFriends(playlistId, next);
    } catch (err) {
      setShown(!next);
      toast(err instanceof ApiError ? err.message : "Couldn't reach the server. Nothing was changed.", 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-3">
      <div className="setting-row">
        <label htmlFor="show-positions">Show friends' positions</label>
        <div className="form-check form-switch">
          <input
            id="show-positions"
            type="checkbox"
            role="switch"
            className="form-check-input"
            checked={shown ?? false}
            disabled={shown === null}
            onChange={(e) => void change(e.target.checked)}
          />
        </div>
      </div>
      {failed && <div className="form-text">Couldn't load this setting.</div>}
    </div>
  );
}

/** Whom the owner shares it with. */
function Access({ playlist }: Pick<Props, 'playlist'>) {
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

  return body;
}
