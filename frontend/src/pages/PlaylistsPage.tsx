// "Your Playlists": playlists the user owns or that are shared with them,
// with the same navigation as the tracks page: name search, owner and artist
// filters, sort, pagination and transcript search (a hit plays its playlist
// from that moment). Filters, sort, search and page live in the URL. Owners
// get edit/delete buttons; delete confirms in a modal.

import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../api/client';
import {
  getLibrary,
  getPlaylist,
  listPlaylistsPage,
  PLAYLIST_SORTS,
  type PlaylistOwnerFilter,
  type PlaylistSort,
} from '../api/endpoints';
import type { Paginated, PlaylistRef, PlaylistSummary, TranscriptSearchHit } from '../api/types';
import CoverArt from '../components/CoverArt';
import DeletePlaylistModal from '../components/playlists/DeletePlaylistModal';
import TranscriptSearch from '../components/TranscriptSearch';
import Pagination, { pageHref } from '../components/tracks/Pagination';
import { formatDateTime } from '../lib/format';
import { useUrlFilters } from '../lib/useUrlFilters';
import { usePlayerActions } from '../player/context';

// Most recently played first; picking it leaves `sort` out of the URL.
const DEFAULT_SORT: PlaylistSort = 'last_played';

export default function PlaylistsPage() {
  const player = usePlayerActions();
  const { searchParams, urlSearch, page, updateParams, searchInput, setSearchInput } = useUrlFilters();
  const ownerParam = searchParams.get('owner');
  const owner: PlaylistOwnerFilter = ownerParam === 'mine' || ownerParam === 'shared' ? ownerParam : '';
  const artist = searchParams.get('artist') ?? '';
  const sortParam = searchParams.get('sort') as PlaylistSort | null;
  const sort: PlaylistSort = sortParam && PLAYLIST_SORTS.includes(sortParam) ? sortParam : DEFAULT_SORT;
  const filtered = Boolean(urlSearch || owner || artist);

  const [artists, setArtists] = useState<string[] | null>(null);
  const [data, setData] = useState<Paginated<PlaylistSummary> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<PlaylistRef | null>(null);
  // Bumped to refetch the list (after a delete, or "Retry").
  const [reloadKey, setReloadKey] = useState(0);

  // Artist filter options.
  useEffect(() => {
    let cancelled = false;
    getLibrary()
      .then((lib) => !cancelled && setArtists(lib.artists.filter((a) => a)))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    listPlaylistsPage({ search: urlSearch, owner, artist, sort, page }, { signal: controller.signal })
      .then((res) => {
        setData(res);
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof ApiError ? err.message : 'Could not load playlists.');
        setLoading(false);
      });
    return () => controller.abort();
  }, [urlSearch, owner, artist, sort, page, reloadKey]);

  // A transcript hit plays its playlist from that track, starting exactly at
  // the hit (not at any saved resume position). If the playlist can't be
  // loaded, the track still plays on its own.
  const playHit = useCallback(
    (hit: TranscriptSearchHit) => {
      const at = { position: hit.start_time, exactPosition: true };
      if (!hit.playlist) return player.playTrack(hit.track, at);
      getPlaylist(hit.playlist.id)
        .then((pl) => {
          const index = pl.items.findIndex((t) => t.id === hit.track.id);
          if (index >= 0) player.playPlaylist({ id: pl.id, name: pl.name }, pl.items, index, at);
          else player.playTrack(hit.track, at);
        })
        .catch(() => player.playTrack(hit.track, at));
    },
    [player],
  );

  return (
    <>
      <div className="d-flex justify-content-between align-items-center mb-4">
        <h2>Your Playlists</h2>
        <div className="d-flex justify-content-end gap-2">
          <Link to="/playlists/upload/" className="btn btn-primary">
            <i className="fas fa-upload me-1"></i>Upload Playlist
          </Link>
          <Link to="/playlists/create/" className="btn btn-primary">
            <i className="fas fa-plus me-1"></i>Create New Playlist
          </Link>
        </div>
      </div>

      <div className="card bg-light mb-4">
        <div className="card-body">
          <form id="playlist-filter-sort-form" onSubmit={(e) => e.preventDefault()}>
            <div className="row g-3 align-items-end">
              <div className="col-md-4">
                <label htmlFor="playlist-search-input" className="form-label">
                  Name Search
                </label>
                <input
                  type="text"
                  id="playlist-search-input"
                  className="form-control"
                  placeholder="Keyword..."
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                />
              </div>
              <div className="col-md-3">
                <label htmlFor="owner-filter" className="form-label">
                  Owner
                </label>
                <select
                  id="owner-filter"
                  className="form-select"
                  value={owner}
                  onChange={(e) => updateParams({ owner: e.target.value })}
                >
                  <option value="">All Playlists</option>
                  <option value="mine">Mine</option>
                  <option value="shared">Shared with Me</option>
                </select>
              </div>
              <div className="col-md-3">
                <label htmlFor="playlist-artist-filter" className="form-label">
                  Contains Artist
                </label>
                <select
                  id="playlist-artist-filter"
                  className="form-select"
                  value={artist}
                  onChange={(e) => updateParams({ artist: e.target.value })}
                >
                  <option value="">All Artists</option>
                  {artists?.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                  {/* Keep a filter from the URL selectable before the library loads. */}
                  {artist && !artists?.includes(artist) && <option value={artist}>{artist}</option>}
                </select>
              </div>
              <div className="col-md-2">
                <label htmlFor="playlist-sort-select" className="form-label">
                  Sort By
                </label>
                <select
                  id="playlist-sort-select"
                  className="form-select"
                  value={sort}
                  onChange={(e) => updateParams({ sort: e.target.value === DEFAULT_SORT ? '' : e.target.value })}
                >
                  <option value="last_played">Last Played</option>
                  <option value="name">Alphabetical</option>
                  <option value="last_modified">Last Modified</option>
                </select>
              </div>
            </div>
            <div className="row g-3 align-items-end mt-2">
              <TranscriptSearch className="col-md-6 col-lg-12" inPlaylists onPick={playHit} />
            </div>
          </form>
        </div>
      </div>

      {error && (
        <div className="alert alert-danger d-flex justify-content-between align-items-center" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-sm btn-outline-danger" onClick={() => setReloadKey((k) => k + 1)}>
            Retry
          </button>
        </div>
      )}

      {!data && loading ? (
        <div className="text-center text-muted my-5">
          <i className="fas fa-spinner fa-spin me-2"></i>Loading playlists...
        </div>
      ) : (
        data && (
          <>
            {data.results.length === 0 && !filtered ? (
              <div className="alert alert-info mt-4">
                You haven't created any playlists yet.{' '}
                <Link to="/playlists/create/" className="alert-link">
                  Create your first playlist!
                </Link>
              </div>
            ) : (
              <div className="list-group" id="playlist-list-container" style={{ opacity: loading ? 0.6 : 1 }}>
                {data.results.length === 0 && <div className="list-group-item text-muted">No playlists found.</div>}
                {data.results.map((p) => (
                  <PlaylistRow
                    key={p.id}
                    playlist={p}
                    showLastPlayed={sort === 'last_played'}
                    onDelete={() => setToDelete({ id: p.id, name: p.name })}
                  />
                ))}
              </div>
            )}

            <Pagination
              page={data.page}
              numPages={data.num_pages}
              hasPrevious={data.has_previous}
              hasNext={data.has_next}
              hrefFor={(p) => pageHref(searchParams, p)}
            />
          </>
        )
      )}

      <DeletePlaylistModal
        playlist={toDelete}
        onHide={() => setToDelete(null)}
        onDeleted={(id) => {
          setToDelete(null);
          setData((d) => d && { ...d, results: d.results.filter((p) => p.id !== id) });
          // Refetch so the page refills from the next one.
          setReloadKey((k) => k + 1);
        }}
      />
    </>
  );
}

function PlaylistRow({
  playlist: p,
  showLastPlayed,
  onDelete,
}: {
  playlist: PlaylistSummary;
  showLastPlayed: boolean;
  onDelete: () => void;
}) {
  const lastPlayed = showLastPlayed ? formatDateTime(p.last_played) : '';
  return (
    <div
      className="list-group-item list-group-item-action d-flex justify-content-between align-items-center"
      data-playlist-id={p.id}
    >
      <Link to={`/playlists/${p.id}/`} className="text-decoration-none d-flex align-items-center flex-grow-1 me-3">
        <CoverArt src={p.image_url} alt={p.name} size={50} className="me-3 flex-shrink-0" />
        <div>
          <h5 className="mb-1">
            {p.name}
            {!p.is_owner && (
              <span className="badge bg-secondary ms-1" title={`Shared with you by ${p.owner_username}`}>
                <i className="fas fa-users me-1"></i>Shared
              </span>
            )}
          </h5>
          {lastPlayed && (
            <p className="mb-0">
              <small className="text-muted">Last played {lastPlayed}</small>
            </p>
          )}
        </div>
      </Link>

      {p.is_owner && (
        <div className="d-flex">
          <Link
            to={`/playlists/${p.id}/edit/`}
            className="btn btn-outline-primary btn-sm me-2"
            title="Edit playlist"
            aria-label={`Edit ${p.name}`}
          >
            <i className="fas fa-pen"></i>
          </Link>
          <button
            type="button"
            className="btn btn-outline-danger btn-sm"
            title="Delete playlist"
            aria-label={`Delete ${p.name}`}
            onClick={onDelete}
          >
            <i className="fas fa-trash"></i>
          </button>
        </div>
      )}
    </div>
  );
}
