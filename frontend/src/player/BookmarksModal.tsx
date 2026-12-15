// Bookmarks modal (port of raw_base.html's #bookmarks-modal): save the
// current position under a name, play a saved bookmark, delete one.

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Modal } from 'react-bootstrap';
import { ApiError } from '../api/client';
import { createBookmark, deleteBookmark, listBookmarks, playBookmark } from '../api/endpoints';
import type { Bookmark } from '../api/types';
import { useToast } from '../components/Toasts';
import { formatDuration } from '../lib/format';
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
    <form id="create-bookmark-form" onSubmit={submit} aria-busy={busy}>
      <div className="input-group mb-3">
        <div className="d-flex flex-column">
          <div className="col-auto">
            <label htmlFor="bookmark-name" className="col-form-label">
              Add new bookmark at current position:
            </label>
          </div>
          <div className="d-flex flex-row align-items-center gap-2">
            <input
              id="bookmark-name"
              name="name"
              type="text"
              className="form-control"
              maxLength={255}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <button className="btn btn-primary" type="submit" disabled={busy}>
              Save
            </button>
          </div>
        </div>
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
      toast('Playback state updated.', 'success');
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
    <Modal show={show} onHide={onHide} centered aria-labelledby="bookmarks-modal-label">
      <Modal.Header closeButton>
        <Modal.Title as="h5" id="bookmarks-modal-label">
          Bookmarks
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <CreateBookmarkForm onCreated={(b) => setBookmarks((list) => [...(list ?? []), b])} />
        <div id="bookmark-list" className="list-group mt-1" style={{ maxHeight: 300, overflowY: 'auto' }}>
          <p>Saved bookmarks:</p>
          {bookmarks === null ? (
            <p className="text-muted">Loading…</p>
          ) : bookmarks.length === 0 ? (
            <p className="text-muted">No bookmarks saved yet.</p>
          ) : (
            bookmarks.map((b) => (
              <div key={b.id} className="list-group-item d-flex justify-content-between align-items-center">
                <div>
                  <h6 className="mb-1">{b.name}</h6>
                  <small className="text-muted">
                    "{b.track ? b.track.name : ''}" at {formatDuration(b.position)}
                  </small>
                </div>
                <div>
                  <button
                    type="button"
                    className="btn btn-sm btn-outline-primary play-bookmark-btn"
                    title="Play bookmark"
                    disabled={playingId !== null}
                    onClick={() => void play(b)}
                  >
                    <i className="fas fa-play"></i>
                  </button>{' '}
                  <button
                    type="button"
                    className="btn btn-sm btn-outline-danger delete-bookmark-btn"
                    title="Delete bookmark"
                    onClick={() => void remove(b)}
                  >
                    <i className="fas fa-trash"></i>
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </Modal.Body>
    </Modal>
  );
}
