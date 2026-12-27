// Bookmarks dialog: save the current position under a name, play a saved
// bookmark, delete one. Those made in the e-reader are here too, with the
// others of their book.

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Modal } from 'react-bootstrap';
import { useLocation, useNavigate } from 'react-router';
import { ApiError } from '../api/client';
import { createBookmark, deleteBookmark, deleteEbookAnnotation, getPlaylist, listGroupedBookmarks, playBookmark } from '../api/endpoints';
import type { BookBookmarks, Bookmark, GroupedBookmarks, PageBookmark } from '../api/types';
import { ErrorAlert } from '../components/PageParts';
import { useToast } from '../components/Toasts';
import { formatTime } from '../lib/format';
import { PLAYER_PATH, pageUnder, usePlayerLinkState } from '../lib/pageCover';
import { openNextAt } from '../reader/openAt';
import { useGuest } from '../sessions/context';
import { setReaderPrefs } from '../reader/prefs';
import { usePlayer, usePlayerTime } from './context';
import { usePlaylistPlayback } from './usePlaylistPlayback';

/** What the server says is wrong, or that it couldn't be reached. */
function errorMessage(err: unknown, action: string): string {
  return err instanceof ApiError && err.status < 500 ? err.allMessages.join(' ') : `Couldn't ${action} the bookmark. Try again.`;
}

/** "Add new bookmark at current position" (its own component: it re-renders with playback time). */
function CreateBookmarkForm({ onCreated }: { onCreated: () => void }) {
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
      await createBookmark(
        currentTrack
          ? { name: name.trim() || currentTrack.name, track_id: currentTrack.id, position, playlist_id: playlist ? playlist.id : null, shuffle }
          : { name: name.trim() || 'Bookmark' },
      );
      toast('Bookmark created.', 'success');
      onCreated();
      setName('');
    } catch (err) {
      console.error('Error:', err);
      toast(errorMessage(err, 'save'), 'error');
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
          placeholder="Name (optional)"
          maxLength={255}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button className="btn btn-primary flex-shrink-0" type="submit" disabled={busy}>
          Save
        </button>
      </div>
    </form>
  );
}

/** One bookmark: `time` is null when it can only be opened in the book. */
function Row({ name, about, time, busy, onPick, onDelete }: {
  name: string;
  about: string;
  time: number | null;
  busy: boolean;
  onPick: () => void;
  onDelete: () => void;
}) {
  return (
    <li className="queue-row">
      <button type="button" className="play-bookmark-btn" title={time === null ? 'Open in the book' : 'Play from here'} disabled={busy} onClick={onPick}>
        <i className={`fas ${time === null ? 'fa-book-open' : 'fa-play'} fa-fw text-primary ps-2`} aria-hidden="true"></i>
        <span className="flex-grow-1 min-w-0">
          <span className="track-name d-block">{name}</span>
          <span className="track-sub d-block text-truncate">{about}</span>
        </span>
        {time !== null && <span className="track-time tabular">{formatTime(time)}</span>}
      </button>
      <button type="button" className="icon-btn delete-bookmark-btn" title="Delete bookmark" aria-label={`Delete ${name}`} onClick={onDelete}>
        <i className="fas fa-trash" aria-hidden="true"></i>
      </button>
    </li>
  );
}

export default function BookmarksModal({ show, onHide }: { show: boolean; onHide: () => void }) {
  const player = usePlayer();
  const guest = useGuest();
  const { resumePoint } = usePlaylistPlayback();
  const toast = useToast();
  const navigate = useNavigate();
  const { covered } = pageUnder(useLocation());
  const linkState = usePlayerLinkState();
  const [found, setFound] = useState<GroupedBookmarks | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // A bookmark is being started: further clicks are ignored until it has loaded.
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  /** A page was opened: the focus goes there. */
  const openedPage = useRef(false);

  // The book that was opened to read stays in the player for as long as that is open.
  const { followDevices } = player;
  const wasCovered = useRef(covered);
  useEffect(() => {
    if (wasCovered.current && !covered) followDevices();
    wasCovered.current = covered;
  }, [covered, followDevices]);

  // Fresh list every time the modal opens.
  useEffect(() => {
    if (!show) return;
    let cancelled = false;
    openedPage.current = false;
    setFailed(false);
    listGroupedBookmarks()
      .then((list) => {
        if (!cancelled) setFound(list);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error('Error:', err);
        setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [show, attempt]);

  /** Start one, and close when that worked. */
  const pick = async (start: () => Promise<void>) => {
    if (busyRef.current) return;
    // Before anything is asked of the server, which would take it for what they play now.
    if (guest) {
      toast(`${guest.host.username} decides what plays. Leave the shared session to open a bookmark.`);
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      await start();
      onHide();
    } catch (err) {
      console.error('Error:', err);
      toast(errorMessage(err, 'play'), 'error');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const play = async (bookmark: Bookmark) => {
    const { state } = await playBookmark(bookmark.id, { device_id: player.deviceId, device_name: player.deviceName });
    player.loadPlaybackState(state);
  };

  /** From the sentence it is at. */
  const playInBook = async ({ playlist }: BookBookmarks, { track, position }: PageBookmark) => {
    const isLatest = player.claimStart();
    const { items } = await getPlaylist(playlist.id);
    if (!isLatest()) return;
    const index = items.findIndex((t) => t.id === track!.id);
    if (index < 0) throw new Error('The segment is not in the playlist any more');
    player.playPlaylist(playlist, items, index, { position: position!, exactPosition: true });
  };

  /** The page it is on. The e-reader is of what is in the player, so that is the book from then on; it doesn't start. */
  const openInBook = async ({ ebook_id, playlist }: BookBookmarks, { start }: PageBookmark) => {
    if (player.playlist?.id !== playlist.id || !player.currentTrack) {
      const isLatest = player.claimStart();
      const { items, kind } = await getPlaylist(playlist.id);
      if (!isLatest()) return;
      if (!items.length) throw new Error('The playlist is empty');
      player.playPlaylist(playlist, items, resumePoint(kind, items) ?? 0, { autoplay: false });
    }
    openNextAt(ebook_id, start);
    openedPage.current = true;
    setReaderPrefs({ view: 'reader' });
    if (!covered) void navigate(PLAYER_PATH, { state: linkState });
  };

  const remove = async (question: string, ask: () => Promise<unknown>, isIt: (b: { id: number | string }) => boolean) => {
    if (!window.confirm(question)) return;
    try {
      await ask().then(
        () => toast('Bookmark deleted.', 'success'),
        (err: unknown) => {
          // Deleted already: on another device, or by a double click.
          if (!(err instanceof ApiError && err.status === 404)) throw err;
        },
      );
      setFound((list) => list && {
        bookmarks: list.bookmarks.filter((b) => !isIt(b)),
        books: list.books.map((book) => ({ ...book, bookmarks: book.bookmarks.filter((b) => !isIt(b)) })).filter((book) => book.bookmarks.length),
      });
      document.getElementById('bookmark-name')?.focus();
    } catch (err) {
      console.error('Error:', err);
      toast(errorMessage(err, 'delete'), 'error');
    }
  };

  const audioRow = (b: Bookmark) => (
    <Row
      key={b.id}
      name={b.name}
      about={b.track ? b.track.name : ''}
      time={b.position}
      busy={busy}
      onPick={() => void pick(() => play(b))}
      onDelete={() => void remove('Delete this bookmark?', () => deleteBookmark(b.id), ({ id }) => id === b.id)}
    />
  );
  const pageRow = (book: BookBookmarks, b: PageBookmark) => (
    <Row
      key={b.id}
      name={b.text || 'Bookmark'}
      about={[b.track?.name ?? 'Page in the book', b.note].filter(Boolean).join(' · ')}
      time={b.position}
      busy={busy}
      onPick={() => void pick(() => (b.position === null ? openInBook(book, b) : playInBook(book, b)))}
      onDelete={() =>
        void remove(b.note ? 'Delete this bookmark and its note?' : 'Delete this bookmark?', () => deleteEbookAnnotation(book.ebook_id, b.id), ({ id }) => id === b.id)
      }
    />
  );

  return (
    <Modal
      show={show}
      onHide={onHide}
      onExited={() => {
        // What opened this window went with the view it was in, or is under the player.
        if (openedPage.current) document.querySelector<HTMLElement>('.focus-sheet main')?.focus({ preventScroll: true });
      }}
      centered
      scrollable
      aria-labelledby="bookmarks-modal-label"
    >
      <Modal.Header closeButton>
        <Modal.Title as="h5" id="bookmarks-modal-label">
          Bookmarks
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {/* What a friend's shared session plays may not be the user's to go back to. */}
        {!guest && <CreateBookmarkForm onCreated={() => setAttempt((n) => n + 1)} />}
        <div id="bookmark-list">
          {failed ? (
            <ErrorAlert message="Couldn't load your bookmarks." onRetry={() => setAttempt((n) => n + 1)} />
          ) : found === null ? (
            <p className="text-muted">Loading…</p>
          ) : !found.bookmarks.length && !found.books.length ? (
            <p className="text-muted mb-0">No bookmarks yet</p>
          ) : (
            <>
              {found.bookmarks.length > 0 && <ul className="queue-list mx-n2">{found.bookmarks.map(audioRow)}</ul>}
              {found.books.map((book) => (
                <section key={book.ebook_id} className="mx-n2" aria-labelledby={`bookmarks-of-${book.ebook_id}`}>
                  <h3 className="queue-heading" id={`bookmarks-of-${book.ebook_id}`}>{book.playlist.name}</h3>
                  <ul className="queue-list">{book.bookmarks.map((b) => (b.kind === 'audio' ? audioRow(b) : pageRow(book, b)))}</ul>
                </section>
              ))}
            </>
          )}
        </div>
      </Modal.Body>
    </Modal>
  );
}
