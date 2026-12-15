// One playlist: play all / play from a track, title filter, transcript search
// with play-at-time, offline save, and (owners) drag-to-reorder and remove.
// Shared-with-me playlists (is_owner false) are read-only.

import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { arrayMove, SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { ApiError } from '../api/client';
import { getPlaylist, removePlaylistTrack, reorderPlaylist } from '../api/endpoints';
import type { PlaylistDetail, PlaylistRef, Track, TranscriptSearchHit } from '../api/types';
import ConfirmModal from '../components/ConfirmModal';
import DeletePlaylistModal from '../components/playlists/DeletePlaylistModal';
import PlaylistOfflineButton from '../components/playlists/PlaylistOfflineButton';
import PlaylistTrackRow from '../components/playlists/PlaylistTrackRow';
import TranscriptSearch from '../components/TranscriptSearch';
import { useToast } from '../components/Toasts';
import { formatDuration } from '../lib/format';
import { usePlayer } from '../player/context';

export default function PlaylistDetailPage() {
  const { id } = useParams();
  // Keyed so moving to another playlist starts from fresh state.
  return <PlaylistDetailView key={id} id={Number(id)} />;
}

function PlaylistDetailView({ id }: { id: number }) {
  const navigate = useNavigate();
  const toast = useToast();
  const player = usePlayer();

  // The title filter lives in ?search= so it survives reloads and back/forward.
  const [searchParams, setSearchParams] = useSearchParams();
  const search = searchParams.get('search') || searchParams.get('search_title') || '';
  const [titleInput, setTitleInput] = useState(search);

  const [playlist, setPlaylist] = useState<PlaylistDetail | null>(null);
  // The title filter `playlist.items` was fetched with (lags `search` while loading).
  const [loadedSearch, setLoadedSearch] = useState(search);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [toRemove, setToRemove] = useState<Track | null>(null);
  const [removing, setRemoving] = useState(false);
  const [toDelete, setToDelete] = useState<PlaylistRef | null>(null);

  // Stable row callbacks (the rows are memoized). Rows play the list shown,
  // which is filtered when a title search is active, as the old page did.
  const { playPlaylist } = player;
  const playRow = useCallback(
    (track: Track) => {
      if (!playlist) return;
      const index = playlist.items.findIndex((t) => t.id === track.id);
      if (index >= 0) playPlaylist({ id: playlist.id, name: playlist.name }, playlist.items, index);
    },
    [playlist, playPlaylist],
  );

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // Debounce typing into the URL; the fetch below follows the URL. `pushed`
  // tells our own URL updates apart from outside ones (e.g. a link with
  // ?search=), which should overwrite the input instead.
  const pushed = useRef(search);
  useEffect(() => {
    if (search !== pushed.current) {
      pushed.current = search;
      setTitleInput(search);
    }
  }, [search]);
  useEffect(() => {
    if (titleInput === pushed.current) return;
    const timer = setTimeout(() => {
      pushed.current = titleInput;
      setSearchParams(titleInput ? { search: titleInput } : {}, { replace: true });
    }, 250);
    return () => clearTimeout(timer);
  }, [titleInput, setSearchParams]);

  useEffect(() => {
    const controller = new AbortController();
    getPlaylist(id, search || undefined, { signal: controller.signal })
      .then((p) => {
        setPlaylist(p);
        setLoadedSearch(search);
        setLoadError(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof ApiError && err.status === 404) setLoadError('Playlist not found.');
        else setLoadError(err instanceof ApiError ? err.message : 'Could not load this playlist.');
      });
    return () => controller.abort();
  }, [id, search]);

  if (loadError && !playlist) {
    return (
      <div className="alert alert-danger">
        {loadError}{' '}
        <Link to="/playlists/" className="alert-link">
          Back to playlists
        </Link>
      </div>
    );
  }
  if (!playlist) {
    return (
      <div className="text-center text-muted my-5">
        <i className="fas fa-spinner fa-spin me-2"></i>Loading playlist...
      </div>
    );
  }

  const ref: PlaylistRef = { id: playlist.id, name: playlist.name };
  // The items shown: filtered when a title search is active. Playback uses
  // this same list, as the old page did.
  const items = playlist.items;
  const isOwner = playlist.is_owner;
  // Reordering a filtered subset would be ambiguous, so it needs the full list.
  const sortable = isOwner && !loadedSearch;

  const playFrom = (index: number) => player.playPlaylist(ref, items, index);

  const playAll = () => {
    if (items.length > 0) playFrom(0);
    else toast('This playlist is empty!', 'warning');
  };

  const playHit = (hit: TranscriptSearchHit) => {
    // Play from the playlist context when the track is in the shown list,
    // starting exactly at the hit (not at any saved resume position).
    const at = { position: hit.start_time, exactPosition: true };
    const index = items.findIndex((t) => t.id === hit.track.id);
    if (index >= 0) player.playPlaylist(ref, items, index, at);
    else player.playTrack(hit.track, at);
  };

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
      toast(`Failed to reorder playlist${err instanceof ApiError ? `: ${err.message}` : '.'}`, 'error');
    });
  };

  const confirmRemove = async () => {
    if (!toRemove) return;
    const track = toRemove;
    setRemoving(true);
    try {
      const res = await removePlaylistTrack(playlist.id, track.id);
      setPlaylist((p) =>
        p && {
          ...p,
          items: p.items.filter((t) => t.id !== track.id),
          track_ids: p.track_ids.filter((t) => t !== track.id),
          track_count: Math.max(0, p.track_count - 1),
          total_duration: Math.max(0, p.total_duration - (track.duration || 0)),
        },
      );
      toast(res.message, 'success');
      setToRemove(null);
    } catch (err) {
      toast(err instanceof ApiError ? `Error: ${err.message}` : 'An error occurred while removing the track.', 'error');
    } finally {
      setRemoving(false);
    }
  };

  const inThisPlaylist = player.playlist?.id === playlist.id;

  return (
    <>
      <div className="d-flex justify-content-between align-items-center mb-4">
        <div>
          <h2 className="mb-0">
            {playlist.name}
            {!isOwner && (
              <span className="badge bg-secondary ms-2 fs-6 align-middle" title={`Shared with you by ${playlist.owner_username}`}>
                <i className="fas fa-users me-1"></i>Shared
              </span>
            )}
          </h2>
          <small className="text-muted">
            <i className="far fa-clock me-1"></i>Total length: {formatDuration(playlist.total_duration)}
          </small>
        </div>
        <div className="d-flex flex-wrap justify-content-end gap-1">
          <button type="button" className="btn btn-success" onClick={playAll}>
            <i className="fas fa-play me-2"></i>Play All
          </button>
          <PlaylistOfflineButton tracks={items} />
          {isOwner && (
            <>
              {/* Opens the upload form with this playlist preselected; it comes back here after. */}
              <Link to={`/upload/?playlist=${playlist.id}`} className="btn btn-outline-primary">
                <i className="fas fa-upload me-2"></i>Upload Track
              </Link>
              <Link to={`/playlists/${playlist.id}/edit/`} className="btn btn-primary">
                <i className="fas fa-pen me-2"></i>Edit Playlist Details
              </Link>
              <button
                type="button"
                className="btn btn-outline-danger"
                title="Delete playlist"
                aria-label="Delete playlist"
                onClick={() => setToDelete(ref)}
              >
                <i className="fas fa-trash"></i>
              </button>
            </>
          )}
        </div>
      </div>

      {loadError && <div className="alert alert-warning">{loadError}</div>}

      <div className="card bg-light mb-4">
        <div className="card-body">
          <form onSubmit={(e) => e.preventDefault()}>
            <div className="row g-3 align-items-end">
              <div className="col-md-6">
                <label htmlFor="title-search-input" className="form-label">
                  Title Search
                </label>
                <input
                  type="text"
                  id="title-search-input"
                  className="form-control"
                  placeholder="Keyword..."
                  value={titleInput}
                  onChange={(e) => setTitleInput(e.target.value)}
                />
              </div>
              <div className="col-md-6">
                <TranscriptSearch playlistId={playlist.id} onPick={playHit} />
              </div>
            </div>
          </form>
        </div>
      </div>

      <div className="row">
        <div className="col-md-4">
          {playlist.image_url ? (
            <img src={playlist.image_url} alt={playlist.name} className="img-fluid rounded mb-3" />
          ) : (
            <div
              className="bg-secondary d-flex align-items-center justify-content-center rounded mb-3"
              style={{ width: '100%', height: 300 }}
            >
              <i className="fas fa-music fa-3x text-white"></i>
            </div>
          )}
        </div>
        <div className="col-md-8">
          <h3>Tracks</h3>
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={items.map((t) => t.id)} strategy={verticalListSortingStrategy}>
              <ul id="playlist-tracks" className="list-group">
                {items.map((track) => {
                  const isCurrent = player.currentTrack?.id === track.id;
                  return (
                    <PlaylistTrackRow
                      key={track.id}
                      track={track}
                      isOwner={isOwner}
                      sortable={sortable}
                      isCurrent={isCurrent}
                      highlighted={isCurrent && inThisPlaylist}
                      isPlaying={isCurrent && player.isPlaying}
                      onPlay={playRow}
                      onRemove={setToRemove}
                    />
                  );
                })}
                {items.length === 0 && (
                  <li className="list-group-item">
                    {loadedSearch ? 'No tracks in this playlist match your search.' : 'This playlist is empty.'}
                  </li>
                )}
              </ul>
            </SortableContext>
          </DndContext>
        </div>
      </div>

      <ConfirmModal
        show={toRemove !== null}
        title="Confirm Removal"
        confirmLabel="Remove"
        busy={removing}
        onConfirm={confirmRemove}
        onHide={() => setToRemove(null)}
      >
        Are you sure you want to remove the track "<strong>{toRemove?.name}</strong>" from this playlist?
      </ConfirmModal>

      <DeletePlaylistModal
        playlist={toDelete}
        onHide={() => setToDelete(null)}
        onDeleted={() => navigate('/playlists/')}
      />
    </>
  );
}
