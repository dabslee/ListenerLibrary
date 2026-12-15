// The library page (port of track_list.html): storage usage, title search,
// artist/playlist filters, sort, transcript search, the paged track list and
// each track's menu. Filters, sort, search and page live in the URL, so they
// survive reloads and work with back/forward.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { getLibrary, listPlaylists, listTracks, TRACK_SORTS, type TrackSort } from '../api/endpoints';
import type { LibraryInfo, Paginated, PlaylistSummary, Track } from '../api/types';
import TranscriptSearch from '../components/TranscriptSearch';
import Pagination, { pageHref } from '../components/tracks/Pagination';
import TrackRow from '../components/tracks/TrackRow';
import { formatBytes } from '../lib/format';
import { usePlayerActions } from '../player/context';

const SEARCH_DEBOUNCE_MS = 300;

export default function TracksPage() {
  const player = usePlayerActions();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSearch = searchParams.get('search') ?? '';
  const artist = searchParams.get('artist') ?? '';
  const playlist = searchParams.get('playlist') ?? '';
  const sortParam = searchParams.get('sort') as TrackSort | null;
  const sort: TrackSort = sortParam && TRACK_SORTS.includes(sortParam) ? sortParam : 'name';
  const page = Math.max(1, parseInt(searchParams.get('page') ?? '1', 10) || 1);

  const [library, setLibrary] = useState<LibraryInfo | null>(null);
  const [menuPlaylists, setMenuPlaylists] = useState<PlaylistSummary[] | null>(null);
  const [data, setData] = useState<Paginated<Track> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Bumped to refetch the list and library (after a delete, or "Retry").
  const [reloadKey, setReloadKey] = useState(0);

  /** Update URL params; any filter change goes back to page 1. */
  const updateParams = useCallback(
    (changes: Record<string, string>, opts: { replace?: boolean } = {}) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(changes)) {
            if (v) next.set(k, v);
            else next.delete(k);
          }
          next.delete('page');
          return next;
        },
        { replace: opts.replace },
      );
    },
    [setSearchParams],
  );

  // Title search: typing updates the input immediately and the URL after a
  // pause. lastCommitted tells our own URL writes apart from back/forward, so
  // an in-flight debounce never clobbers what the user is still typing.
  const [searchInput, setSearchInput] = useState(urlSearch);
  const lastCommitted = useRef(urlSearch);
  useEffect(() => {
    if (urlSearch !== lastCommitted.current) {
      lastCommitted.current = urlSearch;
      setSearchInput(urlSearch);
    }
  }, [urlSearch]);
  useEffect(() => {
    if (searchInput === lastCommitted.current) return;
    const timer = window.setTimeout(() => {
      lastCommitted.current = searchInput;
      updateParams({ search: searchInput }, { replace: true });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput, updateParams]);

  // Filter options, storage usage, and the playlists offered in track menus
  // (the full summaries carry updated_at for the menu's "Modified" sort).
  useEffect(() => {
    let cancelled = false;
    getLibrary()
      .then((lib) => !cancelled && setLibrary(lib))
      .catch(() => {});
    listPlaylists()
      .then((pls) => !cancelled && setMenuPlaylists(pls.filter((p) => p.is_owner)))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    listTracks({ search: urlSearch, artist, playlist, sort, page }, { signal: controller.signal })
      .then((res) => {
        setData(res);
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Could not load tracks.');
        setLoading(false);
      });
    return () => controller.abort();
  }, [urlSearch, artist, playlist, sort, page, reloadKey]);

  const replaceTrack = useCallback((updated: Track) => {
    setData((d) => d && { ...d, results: d.results.map((t) => (t.id === updated.id ? updated : t)) });
  }, []);

  const onDeleted = useCallback((deleted: Track) => {
    setData((d) => d && { ...d, results: d.results.filter((t) => t.id !== deleted.id) });
    setReloadKey((k) => k + 1);
  }, []);

  // Menus fall back to the library's playlist list if the summaries failed.
  const playlistsForMenu = useMemo(() => menuPlaylists ?? library?.playlists ?? [], [menuPlaylists, library]);
  // One object for every row, so the memoized rows skip re-rendering when
  // only this page's own state (e.g. the search box) changes.
  const trackMenu = useMemo(
    () => ({ playlists: playlistsForMenu, onTrackChange: replaceTrack, onDeleted }),
    [playlistsForMenu, replaceTrack, onDeleted],
  );

  const storage = library?.storage;

  return (
    <>
      <div className="d-flex justify-content-between align-items-center mb-4">
        <h2>Your Tracks</h2>
        <div className="d-flex flex-column flex-md-row align-items-md-center gap-3">
          {storage && (
            <span className={`small fst-italic ${storage.percentage > 75 ? 'text-danger' : 'text-muted'}`}>
              {formatBytes(storage.usage)} / {formatBytes(storage.limit)} ({(storage.percentage || 0).toFixed(1)}%) used.
            </span>
          )}
          <Link to="/upload/" className="btn btn-primary">
            <i className="fas fa-upload me-1"></i> Upload Track
          </Link>
        </div>
      </div>

      <div className="card bg-light mb-4">
        <div className="card-body">
          <form id="filter-sort-form" onSubmit={(e) => e.preventDefault()}>
            <div className="row g-3 align-items-end">
              <div className="col-md-4">
                <label htmlFor="title-search-input" className="form-label">
                  Title Search
                </label>
                <input
                  type="text"
                  id="title-search-input"
                  className="form-control"
                  placeholder="Keyword..."
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                />
              </div>
              <div className="col-md-3">
                <label htmlFor="artist-filter" className="form-label">
                  Artist
                </label>
                <select
                  id="artist-filter"
                  className="form-select"
                  value={artist}
                  onChange={(e) => updateParams({ artist: e.target.value })}
                >
                  <option value="">All Artists</option>
                  {library?.artists
                    .filter((a) => a)
                    .map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  {/* Keep a filter from the URL selectable before the library loads. */}
                  {artist && !library?.artists.includes(artist) && <option value={artist}>{artist}</option>}
                </select>
              </div>
              <div className="col-md-3">
                <label htmlFor="playlist-filter" className="form-label">
                  Playlist
                </label>
                <select
                  id="playlist-filter"
                  className="form-select"
                  value={playlist}
                  onChange={(e) => updateParams({ playlist: e.target.value })}
                >
                  <option value="">All Tracks</option>
                  {library?.playlists.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {p.name}
                    </option>
                  ))}
                  {playlist && !library?.playlists.some((p) => String(p.id) === playlist) && (
                    <option value={playlist}>Playlist {playlist}</option>
                  )}
                </select>
              </div>
              <div className="col-md-2">
                <label htmlFor="sort-select" className="form-label">
                  Sort By
                </label>
                <select
                  id="sort-select"
                  className="form-select"
                  value={sort}
                  onChange={(e) => updateParams({ sort: e.target.value === 'name' ? '' : e.target.value })}
                >
                  <option value="name">Alphabetical</option>
                  <option value="last_played">Last Played</option>
                  <option value="last_modified">Last Modified</option>
                </select>
              </div>
            </div>
            <div className="row g-3 align-items-end mt-2">
              <TranscriptSearch
                className="col-md-6 col-lg-12"
                // Exact seek: don't apply the locally saved resume position.
                onPick={(hit) => player.playTrack(hit.track, { position: hit.start_time, exactPosition: true })}
              />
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
        <div className="text-center my-5">
          <div className="spinner-border text-secondary" role="status">
            <span className="visually-hidden">Loading...</span>
          </div>
        </div>
      ) : (
        data && (
          <>
            <div className="list-group" id="track-list-container" style={{ opacity: loading ? 0.6 : 1 }}>
              {data.results.length === 0 ? (
                <div className="list-group-item text-muted">No tracks found.</div>
              ) : (
                data.results.map((track) => (
                  <TrackRow
                    key={track.id}
                    track={track}
                    showLastPlayed={sort === 'last_played'}
                    menu={trackMenu}
                  />
                ))
              )}
            </div>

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
    </>
  );
}
