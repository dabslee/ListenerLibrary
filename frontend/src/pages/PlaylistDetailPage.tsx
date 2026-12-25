// One playlist: an album, a podcast, an audiobook or a mix. The main button
// plays it (podcasts and audiobooks resume where the listener stopped); the
// list can be filtered by title, its transcripts searched, the whole thing
// saved for offline and, by its owner, reordered and edited.
// The owner can share it with friends. Shared-with-me playlists (is_owner
// false) are read-only, but can be removed from one's own.

import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type UniqueIdentifier,
} from '@dnd-kit/core';
import { arrayMove, SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Dropdown } from 'react-bootstrap';
import { Link, useParams } from 'react-router';
import { ApiError, ignoreGone } from '../api/client';
import { getPlaylist, removePlaylistTrack, reorderPlaylist, unsharePlaylist, updatePlaylist } from '../api/endpoints';
import type { PlaylistDetail, PlaylistRef, Track, TrackType, TranscriptSearchHit } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { focusIfLost } from '../lib/focus';
import ConfirmModal from '../components/ConfirmModal';
import Avatar from '../components/Avatar';
import { recheckSavedTracks, updateSavedTracks } from '../offline';
import CoverArt from '../components/CoverArt';
import { EmptyState, ErrorAlert, Meter, RowsSkeleton, SearchBox } from '../components/PageParts';
import BookFriends from '../components/playlists/BookFriends';
import EbookModal from '../components/playlists/EbookModal';
import DeletePlaylistModal from '../components/playlists/DeletePlaylistModal';
import PlaylistOfflineButton from '../components/playlists/PlaylistOfflineButton';
import PlaylistTrackRow from '../components/playlists/PlaylistTrackRow';
import ShareModal from '../components/playlists/ShareModal';
import TranscriptSearch from '../components/TranscriptSearch';
import { MENU_POPPER } from '../lib/menu';
import { useToast } from '../components/Toasts';
import { useCoverTint } from '../lib/coverColor';
import { formatLong } from '../lib/format';
import { countLabel, kindLabel, TRACK_TYPES } from '../lib/media';
import { useNavigateWhenShown } from '../lib/pageCover';
import { useOwnPlaylists } from '../lib/useOwnPlaylists';
import { useUrlFilters } from '../lib/useUrlFilters';
import { artistTracksHref } from '../player/ArtistLink';
import { usePlayer, usePlayerTime } from '../player/context';
import { isFinished } from '../player/logic';
import { resumes, usePlaylistPlayback } from '../player/usePlaylistPlayback';

/** A short list needs no title filter. */
const FILTER_FROM = 8;

export default function PlaylistDetailPage() {
  const { id } = useParams();
  // Keyed so moving to another playlist starts from fresh state.
  return <PlaylistDetailView key={id} id={Number(id)} />;
}

function PlaylistDetailView({ id }: { id: number }) {
  const navigate = useNavigateWhenShown();
  const { user } = useAuth();
  const toast = useToast();
  const player = usePlayer();
  const playback = usePlaylistPlayback();
  const ownPlaylists = useOwnPlaylists();
  // The title filter lives in ?search= so it survives reloads and back/forward.
  const { searchInput, setSearchInput } = useUrlFilters();

  const [playlist, setPlaylist] = useState<PlaylistDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [reordering, setReordering] = useState(false);
  const [toRemove, setToRemove] = useState<Track | null>(null);
  const removedFrom = useRef(0);
  const [removing, setRemoving] = useState(false);
  const [toDelete, setToDelete] = useState<PlaylistRef | null>(null);
  const [sharing, setSharing] = useState<PlaylistRef | null>(null);
  /** Counts how often the sharing dialog was used. */
  const [shares, setShares] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const [leaveBusy, setLeaveBusy] = useState(false);
  const [ebookOf, setEbookOf] = useState<PlaylistRef | null>(null);
  const tint = useCoverTint(playlist?.image_url);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  useEffect(() => {
    const controller = new AbortController();
    getPlaylist(id, undefined, { signal: controller.signal })
      .then((p) => {
        setPlaylist(p);
        setLoadError(null);
        void updateSavedTracks(p.items).catch(() => {});
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setNotFound(err instanceof ApiError && err.status === 404);
        setLoadError(err instanceof ApiError ? err.message : "Couldn't load this playlist.");
      });
    return () => controller.abort();
  }, [id, reloadKey]);

  // Stable row callbacks (the rows are memoized). A row always plays the
  // whole playlist from that track on, also while a filter hides the others.
  const { playPlaylist, playTrack, syncPlaylist } = player;
  useEffect(() => {
    if (playlist) syncPlaylist(playlist, playlist.items);
  }, [playlist, syncPlaylist]);
  const playRow = useCallback(
    (track: Track, at?: { position: number; exactPosition: boolean }) => {
      if (!playlist) return;
      const index = playlist.items.findIndex((t) => t.id === track.id);
      if (index >= 0) playPlaylist({ id: playlist.id, name: playlist.name }, playlist.items, index, at);
      else playTrack(track, at);
    },
    [playlist, playPlaylist, playTrack],
  );
  const onRowPlay = useCallback((track: Track) => playRow(track), [playRow]);
  const playHit = (hit: TranscriptSearchHit) => playRow(hit.track, { position: hit.start_time, exactPosition: true });

  const dropTrack = useCallback((track: Track) => {
    setPlaylist((p) => {
      if (!p) return p;
      const items = p.items.filter((t) => t.id !== track.id);
      const track_ids = p.track_ids.filter((t) => t !== track.id);
      const next = {
        ...p,
        items,
        track_ids,
        track_count: Math.max(0, p.track_count - 1),
        total_duration: Math.max(0, p.total_duration - (track.duration || 0)),
      };
      // What is left may have one artist, or be all of one type (not known
      // while a search shows only some of it).
      if (items.length === track_ids.length) {
        const only = <T,>(values: T[]): T | null => (new Set(values).size === 1 ? values[0] : null);
        next.artist = only(items.map((t) => t.artist || null));
        next.kind = items.length ? (only(items.map((t) => t.type)) ?? 'mixed') : null;
      }
      return next;
    });
  }, []);

  const isOwner = playlist?.is_owner ?? false;
  const menu = useMemo(
    () => ({
      playlists: ownPlaylists.filter((p) => p.id !== id),
      onTrackChange: (t: Track) => setPlaylist((p) => p && { ...p, items: p.items.map((x) => (x.id === t.id ? t : x)) }),
      onDeleted: dropTrack,
      extras: isOwner
        ? (track: Track, close: () => void) => (
            <button
              type="button"
              className="list-group-item list-group-item-action"
              onClick={() => {
                close();
                removedFrom.current = track.id;
                setToRemove(track);
              }}
            >
              <i className="fas fa-circle-minus me-2"></i> Remove from this playlist
            </button>
          )
        : undefined,
    }),
    [ownPlaylists, id, isOwner, dropTrack],
  );

  if (!playlist) {
    if (notFound) {
      return (
        <EmptyState
          isPage
          icon="fa-layer-group"
          title="Playlist not found"
          actions={
            <Link to="/playlists/" className="btn btn-primary">
              All playlists
            </Link>
          }
        >
          It may have been deleted or is no longer shared with you.
        </EmptyState>
      );
    }
    if (loadError) return <ErrorAlert message={loadError} onRetry={() => setReloadKey((k) => k + 1)} />;
    return (
      <>
        <div className="hero mb-4">
          <div className="hero-inner">
            <div className="skeleton cover"></div>
          </div>
        </div>
        <RowsSkeleton />
      </>
    );
  }

  const { items, kind } = playlist;
  const ref: PlaylistRef = { id: playlist.id, name: playlist.name };
  const term = searchInput.trim().toLowerCase();
  const shown = term ? items.filter((t) => t.name.toLowerCase().includes(term)) : items;
  // Reordering a filtered subset would be ambiguous, so it needs the full list.
  const sorting = reordering && isOwner && !term;
  const isBook = kind === 'audiobook';

  // The main button: pause, carry on, or start.
  const current = playback.isCurrent(playlist.id);
  const playing = playback.isPlaying(playlist.id);
  const resumeAt = playback.resumePoint(kind, items);
  const positionOf = (t: Track) => player.getPodcastPosition(t.id, t.position, t.position_recorded_at_ms);
  const resuming = current || (resumeAt !== null && (resumeAt > 0 || positionOf(items[resumeAt]) >= 5));
  const onMain = () => (current ? player.togglePlay() : playback.start(playlist));

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = items.findIndex((t) => t.id === active.id);
    const to = items.findIndex((t) => t.id === over.id);
    if (from < 0 || to < 0) return;
    const previous = playlist;
    const reordered = arrayMove(items, from, to);
    setPlaylist({ ...playlist, items: reordered, track_ids: reordered.map((t) => t.id) });
    reorderPlaylist(playlist.id, reordered.map((t) => t.id)).catch((err: unknown) => {
      setPlaylist(previous);
      toast(`Couldn't save the new order${err instanceof ApiError ? `: ${err.message}` : '.'}`, 'error');
    });
  };

  const titleOf = (dragged: UniqueIdentifier) => items.find((t) => t.id === dragged)?.name ?? 'Track';
  const placeOf = (over: UniqueIdentifier) => `position ${items.findIndex((t) => t.id === over) + 1} of ${items.length}`;
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${titleOf(active.id)}, ${placeOf(active.id)}.`,
    onDragOver: ({ active, over }) => (over ? `${titleOf(active.id)}, ${placeOf(over.id)}.` : undefined),
    onDragEnd: ({ active, over }) => `${titleOf(active.id)} dropped${over ? `, ${placeOf(over.id)}` : ''}.`,
    onDragCancel: ({ active }) => `${titleOf(active.id)} is back where it was.`,
  };

  const confirmRemove = async () => {
    if (!toRemove) return;
    const track = toRemove;
    setRemoving(true);
    try {
      const res = await removePlaylistTrack(playlist.id, track.id);
      dropTrack(track);
      toast(res.message, 'success');
      setToRemove(null);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Couldn't remove the track.", 'error');
    } finally {
      setRemoving(false);
    }
  };

  const setType = async (type: TrackType) => {
    const form = new FormData();
    form.set('track_type', type);
    try {
      await updatePlaylist(playlist.id, form);
      toast(type === 'song' ? 'This is now music.' : `This is now ${type === 'podcast' ? 'a podcast' : 'an audiobook'}.`, 'success');
      setReloadKey((k) => k + 1);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Couldn't change the type.", 'error');
    }
  };

  const leave = async () => {
    if (!user) return;
    setLeaveBusy(true);
    try {
      await unsharePlaylist(playlist.id, user.id).catch(ignoreGone);
      toast(`Removed "${playlist.name}".`, 'success');
      setLeaving(false);
      recheckSavedTracks();
      void player.recheckAccess();
      navigate('/playlists/', { replace: true });
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Couldn't remove the playlist.", 'error');
    } finally {
      setLeaveBusy(false);
    }
  };

  const hasTranscripts = items.some((t) => t.transcript_status === 'completed');

  return (
    <>
      <header className="hero" style={tint}>
        <div className="hero-inner">
          <CoverArt src={playlist.image_url} kind={kind} />
          <div className="min-w-0 flex-grow-1">
            <div className="small fw-semibold mb-1">
              {kindLabel(kind)}
              {!isOwner && (
                <span className="text-muted fw-normal">
                  {' shared by '}
                  <Avatar name={playlist.owner_username} url={playlist.owner_avatar_url} size={20} /> {playlist.owner_username}
                </span>
              )}
            </div>
            <h1>{playlist.name}</h1>
            <div className="hero-meta">
              {playlist.artist && playlist.artist !== playlist.name && (
                <>
                  {isOwner ? (
                    <Link className="artist plain-link" to={artistTracksHref(playlist.artist)}>
                      {playlist.artist}
                    </Link>
                  ) : (
                    <span className="artist">{playlist.artist}</span>
                  )}
                  {' · '}
                </>
              )}
              {countLabel(playlist.track_count, kind)}
              {playlist.total_duration > 0 && ` · ${formatLong(playlist.total_duration)}`}
            </div>
            {isBook && <BookProgress items={items} name={playlist.name} resumeAt={resumeAt} positionOf={positionOf} />}
          </div>
        </div>
      </header>

      <div className="action-bar">
        <button type="button" id="play-playlist-btn" className="btn btn-primary btn-lg" disabled={!items.length} onClick={onMain}>
          <i className={`fas ${playing ? 'fa-pause' : 'fa-play'} me-2`} aria-hidden="true"></i>
          {playing ? 'Pause' : resuming ? 'Resume' : 'Play'}
        </button>
        {!resumes(kind) && items.length > 1 && (
          <button
            type="button"
            className="icon-btn"
            title="Shuffle play"
            aria-label="Shuffle play"
            onClick={() => playback.start(playlist, { shuffle: true })}
          >
            <i className="fas fa-shuffle" aria-hidden="true"></i>
          </button>
        )}
        <PlaylistOfflineButton playlist={playlist} />
        {isOwner && (
          <Dropdown>
            <Dropdown.Toggle as="button" type="button" id="playlist-menu-btn" className="icon-btn" bsPrefix="playlist-menu" aria-label="Playlist options" title="Options">
              <i className="fas fa-ellipsis" aria-hidden="true"></i>
            </Dropdown.Toggle>
            <Dropdown.Menu className="playlist-menu" popperConfig={MENU_POPPER}>
              {/* Opens the upload form with this playlist preselected; it comes back here after. */}
              <Dropdown.Item as={Link} to={`/upload/?playlist=${playlist.id}`}>
                <i className="fas fa-arrow-up-from-bracket" aria-hidden="true"></i>Upload a track
              </Dropdown.Item>
              <Dropdown.Item as={Link} to={`/playlists/${playlist.id}/edit/`}>
                <i className="fas fa-pen" aria-hidden="true"></i>Edit playlist
              </Dropdown.Item>
              <Dropdown.Item as="button" type="button" onClick={() => setSharing(ref)}>
                <i className="fas fa-user-group" aria-hidden="true"></i>Share
              </Dropdown.Item>
              {(isBook || playlist.ebook_id) && (
                <Dropdown.Item as="button" type="button" onClick={() => setEbookOf(ref)}>
                  <i className="fas fa-book-open" aria-hidden="true"></i>
                  {playlist.ebook_id ? 'Manage EPUB' : 'Add EPUB'}
                </Dropdown.Item>
              )}
              {items.length > 1 && (
                <Dropdown.Item
                  as="button"
                  type="button"
                  onClick={() => {
                    setSearchInput('');
                    setReordering(true);
                  }}
                >
                  <i className="fas fa-arrow-down-up-across-line" aria-hidden="true"></i>Reorder tracks
                </Dropdown.Item>
              )}
              {items.length > 0 && (
                <>
                  <Dropdown.Divider />
                  <Dropdown.Header as="div">Type</Dropdown.Header>
                  {TRACK_TYPES.map((t) => (
                    <Dropdown.Item key={t.value} as="button" type="button" aria-current={kind === t.value ? 'true' : undefined} onClick={() => kind !== t.value && void setType(t.value)}>
                      <i className={`fas ${kind === t.value ? 'fa-check' : t.icon}`} aria-hidden="true"></i>
                      {t.value === 'song' ? 'Music' : t.label}
                    </Dropdown.Item>
                  ))}
                </>
              )}
              <Dropdown.Divider />
              <Dropdown.Item as="button" type="button" className="text-danger" onClick={() => setToDelete(ref)}>
                <i className="fas fa-trash" aria-hidden="true"></i>Delete playlist
              </Dropdown.Item>
            </Dropdown.Menu>
          </Dropdown>
        )}
        {!isOwner && (
          <Dropdown>
            <Dropdown.Toggle as="button" type="button" id="playlist-menu-btn" className="icon-btn" bsPrefix="playlist-menu" aria-label="Playlist options" title="Options">
              <i className="fas fa-ellipsis" aria-hidden="true"></i>
            </Dropdown.Toggle>
            <Dropdown.Menu className="playlist-menu" popperConfig={MENU_POPPER}>
              <Dropdown.Item as="button" type="button" className="text-danger" onClick={() => setLeaving(true)}>
                <i className="fas fa-circle-minus" aria-hidden="true"></i>Remove from my playlists
              </Dropdown.Item>
            </Dropdown.Menu>
          </Dropdown>
        )}
      </div>

      {loadError && <ErrorAlert message={loadError} onRetry={() => setReloadKey((k) => k + 1)} />}

      {isBook && <BookFriends playlistId={playlist.id} version={shares} />}

      {(items.length >= FILTER_FROM || searchInput || hasTranscripts) && (

        <form role="search" className="playlist-tools" onSubmit={(e) => e.preventDefault()}>
          {(items.length >= FILTER_FROM || searchInput) && (
            <SearchBox id="title-search-input" label="Search playlist" value={searchInput} onChange={setSearchInput} />
          )}
          {hasTranscripts && <TranscriptSearch pill playlistId={playlist.id} onPick={playHit} />}
        </form>
      )}

      {sorting && (
        <div className="d-flex align-items-center justify-content-between gap-3 mb-2">
          <span className="text-muted">Drag to reorder</span>
          <button type="button" className="btn btn-primary" onClick={() => {
              setReordering(false);
              document.getElementById('playlist-menu-btn')?.focus();
            }}>
            Done
          </button>
        </div>
      )}

      {shown.length > 0 ? (
        <DndContext sensors={sensors} collisionDetection={closestCenter} accessibility={{ announcements }} onDragEnd={onDragEnd}>
          <SortableContext items={shown.map((t) => t.id)} strategy={verticalListSortingStrategy}>
            <ul id="playlist-tracks" className="track-list">
              {shown.map((track) => (
                <PlaylistTrackRow
                  key={track.id}
                  track={track}
                  sorting={sorting}
                  number={isBook ? items.indexOf(track) + 1 : undefined}
                  hideArtist={!!playlist.artist && track.artist === playlist.artist}
                  menu={menu}
                  onPlay={onRowPlay}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      ) : term ? (
        <EmptyState icon="fa-filter" title="No titles match" />
      ) : (
        <EmptyState
          icon="fa-music"
          title="No tracks yet"
          actions={
            isOwner && (
              <>
                <Link to={`/playlists/${playlist.id}/edit/`} className="btn btn-primary">
                  Add tracks
                </Link>
                <Link to={`/upload/?playlist=${playlist.id}`} className="btn btn-secondary">
                  Upload a track
                </Link>
              </>
            )
          }
        />
      )}

      <ConfirmModal
        show={toRemove !== null}
        title="Remove track"
        confirmLabel="Remove"
        busy={removing}
        onConfirm={confirmRemove}
        onHide={() => setToRemove(null)}
        onExited={() => {
          // Its row, or the playlist's own menu when that is gone.
          focusIfLost(`[data-testid="kebab-menu-${removedFrom.current}"]`);
          focusIfLost('#playlist-menu-btn');
        }}
      >
        Remove "<strong>{toRemove?.name}</strong>" from this playlist? It stays in your library.
      </ConfirmModal>

      <ShareModal
        playlist={sharing}
        onHide={() => setSharing(null)}
        onExited={() => {
          setShares((n) => n + 1);
          focusIfLost('#playlist-menu-btn');
        }}
      />

      <ConfirmModal
        show={leaving}
        title="Remove playlist"
        confirmLabel="Remove"
        busy={leaveBusy}
        onConfirm={() => void leave()}
        onHide={() => setLeaving(false)}
        onExited={() => focusIfLost('#playlist-menu-btn')}
      >
        Remove "<strong>{playlist.name}</strong>" from your playlists? To get it back, {playlist.owner_username} has to share it again.
      </ConfirmModal>

      <EbookModal
        playlist={ebookOf}
        onHide={() => {
          setEbookOf(null);
          focusIfLost('#playlist-menu-btn');
        }}
        onChange={(ebook_id) => setPlaylist((p) => p && { ...p, ebook_id })}
      />

      <DeletePlaylistModal playlist={toDelete} onHide={() => setToDelete(null)} onDeleted={() => navigate('/playlists/', { replace: true })} />
    </>
  );
}

interface BookProgressProps {
  items: Track[];
  name: string;
  resumeAt: number | null;
  positionOf: (track: Track) => number;
}

/** How far into the whole book the listener is. */
function BookProgress(props: BookProgressProps) {
  const { currentTrack, ended } = usePlayer();
  const { items, resumeAt, positionOf } = props;
  const live = currentTrack && !ended ? items.findIndex((t) => t.id === currentTrack.id) : -1;
  if (live >= 0) return <LiveBookProgress {...props} index={live} />;
  if (resumeAt !== null) return <BookProgressView {...props} index={resumeAt} position={positionOf(items[resumeAt])} />;
  const last = items.at(-1);
  if (last && (last.last_played || last.id === currentTrack?.id) && isFinished(positionOf(last), last.duration)) {
    return (
      <div className="book-progress">
        <i className="fas fa-check me-1" aria-hidden="true"></i>Finished
      </div>
    );
  }
  return null;
}

/** Follows playback, so only this re-renders as it goes. */
function LiveBookProgress(props: BookProgressProps & { index: number }) {
  return <BookProgressView {...props} position={usePlayerTime().position} />;
}

function BookProgressView({ items, name, index, position }: BookProgressProps & { index: number; position: number }) {
  const sum = (list: Track[]) => list.reduce((total, t) => total + (t.duration || 0), 0);
  const total = sum(items);
  const done = sum(items.slice(0, index)) + position;
  if (total <= 0 || done < 5) return null;
  return (
    <div className="book-progress">
      <div className="d-flex justify-content-between gap-3 mb-1">
        <span>
          Chapter {index + 1} of {items.length}
        </span>
        <span>{formatLong(total - done)} left</span>
      </div>
      <Meter fraction={done / total} label={`Progress in ${name}`} />
    </div>
  );
}
