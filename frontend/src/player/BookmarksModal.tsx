// Bookmarks dialog: save the current position under a name, play a saved
// bookmark, delete one.

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Modal } from 'react-bootstrap';
import { ApiError } from '../api/client';
import { createBookmark, deleteBookmark, listBookmarks, playBookmark } from '../api/endpoints';
import type { Bookmark } from '../api/types';
import { useToast } from '../components/Toasts';
import { formatTime } from '../lib/format';
import { usePlayer, usePlayerTime } from './context';

function errorMessage(err: unknown): string {
  return err instanceof ApiError ? err.allMessages.join(' ') : 'An error occurred.';
}

/** "Add new bookmark at current position" (its own component: it re-renders with playback time). */
function CreateBookmarkForm({ onCreated }: { onCreated: (b: Bookmark) => void }) {
  const { currentTrack, playlist, shuffle } = usePlayer();
  const { position } = usePlayerTime();
  const toast = useToast();
  const [name, setName] = useState('');
  // A ref as well as state: a second submit (double-click, Enter twice) can
  // arrive before the re-render that disables the button.
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      // What this device shows now; without a track the server falls back
      // to the stored playback state.
      const { bookmark } = await createBookmark(
        currentTrack
          ? { name, track_id: currentTrack.id, position, playlist_id: playlist ? playlist.id : null, shuffle }
          : { name },
      );
      toast('Bookmark created.', 'success');
      onCreated(bookmark);
      setName('');
    } catch (err) {
      console.error('Error:', err);
      toast(errorMessage(err), 'error');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <form id="create-bookmark-form" className="mb-4" onSubmit={submit} aria-busy={busy}>
      <label htmlFor="bookmark-name" className="form-label text-muted">
        {currentTrack ? (
          <>
            Bookmark <strong>{currentTrack.name}</strong> at <span className="tabular">{formatTime(position)}</span>
          </>
        ) : (
          'Bookmark the current position'
        )}
      </label>
      <div className="d-flex gap-2">
        <input
          id="bookmark-name"
          name="name"
          type="text"
          className="form-control"
          placeholder="Name"
          maxLength={255}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button className="btn btn-primary" type="submit" disabled={busy}>
          Save
        </button>
      </div>
    </form>
  );
}

export default function BookmarksModal({ show, onHide }: { show: boolean; onHide: () => void }) {
  const player = usePlayer();
  const toast = useToast();
  const [bookmarks, setBookmarks] = useState<Bookmark[] | null>(null);
  // The bookmark being started: further play clicks are ignored until it has loaded.
  const playingRef = useRef<number | null>(null);
  const [playingId, setPlayingId] = useState<number | null>(null);

  // Fresh list every time the modal opens.
  useEffect(() => {
    if (!show) return;
    let cancelled = false;
    listBookmarks()
      .then((list) => {
        if (!cancelled) setBookmarks(list);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error('Error:', err);
        toast(errorMessage(err), 'error');
        setBookmarks([]);
      });
    return () => {
      cancelled = true;
    };
  }, [show, toast]);

  const play = async (bookmark: Bookmark) => {
    if (playingRef.current !== null) return;
    playingRef.current = bookmark.id;
    setPlayingId(bookmark.id);
    try {
      const { state } = await playBookmark(bookmark.id, { device_id: player.deviceId, device_name: player.deviceName });
      player.loadPlaybackState(state);
      onHide();
    } catch (err) {
      console.error('Error:', err);
      toast(errorMessage(err), 'error');
    } finally {
      playingRef.current = null;
      setPlayingId(null);
    }
  };

  const remove = async (bookmark: Bookmark) => {
    if (!window.confirm('Are you sure you want to delete this bookmark?')) return;
    try {
      const res = await deleteBookmark(bookmark.id);
      toast(res.message, 'success');
      setBookmarks((list) => (list ? list.filter((b) => b.id !== bookmark.id) : list));
    } catch (err) {
      console.error('Error:', err);
      toast(errorMessage(err), 'error');
    }
  };

  return (
    <Modal show={show} onHide={onHide} centered scrollable aria-labelledby="bookmarks-modal-label">
      <Modal.Header closeButton>
        <Modal.Title as="h5" id="bookmarks-modal-label">
          Bookmarks
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <CreateBookmarkForm onCreated={(b) => setBookmarks((list) => [...(list ?? []), b])} />
        <div id="bookmark-list">
          {bookmarks === null ? (
            <p className="text-muted">Loading…</p>
          ) : bookmarks.length === 0 ? (
            <p className="text-muted mb-0">No bookmarks yet. Save one to come back to a passage later.</p>
          ) : (
            <ul className="queue-list mb-0 mx-n2">
              {bookmarks.map((b) => (
                <li key={b.id} className="queue-row">
                  <button type="button" className="play-bookmark-btn" title="Play from here" disabled={playingId !== null} onClick={() => void play(b)}>
                    <i className="fas fa-play text-primary ps-2" aria-hidden="true"></i>
                    <span className="flex-grow-1 min-w-0">
                      <span className="track-name d-block">{b.name}</span>
                      <span className="track-sub d-block text-truncate">{b.track ? b.track.name : ''}</span>
                    </span>
                    <span className="track-time tabular">{formatTime(b.position)}</span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn delete-bookmark-btn"
                    title="Delete bookmark"
                    aria-label={`Delete ${b.name}`}
                    onClick={() => void remove(b)}
                  >
                    <i className="fas fa-trash" aria-hidden="true"></i>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Modal.Body>
    </Modal>
  );
}
