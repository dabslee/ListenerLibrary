// The library page: every track, with search, type, artist and playlist
// filters, sort, transcript search and each track's menu. Filters, sort,
// search and page live in the URL, so they survive reloads and work with
// back/forward.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../api/client';
import { getLibrary, listTracks, TRACK_SORTS, type TrackSort } from '../api/endpoints';
import type { LibraryInfo, Paginated, Track } from '../api/types';
import { EmptyState, ErrorAlert, FilterBar, RowsSkeleton, SearchBox, SelectFilter, TypeFilter } from '../components/PageParts';
import TranscriptSearch from '../components/TranscriptSearch';
import Pagination, { pageHref } from '../components/tracks/Pagination';
import TrackRow from '../components/tracks/TrackRow';
import { moveFocus } from '../lib/focus';
import { isTrackType } from '../lib/media';
import { useOwnPlaylists } from '../lib/useOwnPlaylists';
import { usePlayHit } from '../lib/usePlayHit';
import { useUrlFilters } from '../lib/useUrlFilters';

// Most recently played first; picking it leaves `sort` out of the URL.
const DEFAULT_SORT: TrackSort = 'last_played';
const PER_PAGE = 30;

export default function TracksPage() {
  const { searchParams, urlSearch, page, updateParams, searchInput, setSearchInput } = useUrlFilters();
  const playHit = usePlayHit();
  const artist = searchParams.get('artist') ?? '';
  const playlist = searchParams.get('playlist') ?? '';
  const typeParam = searchParams.get('type');
  const type = isTrackType(typeParam) ? typeParam : '';
  const sortParam = searchParams.get('sort') as TrackSort | null;
  const sort: TrackSort = sortParam && TRACK_SORTS.includes(sortParam) ? sortParam : DEFAULT_SORT;

  const [library, setLibrary] = useState<LibraryInfo | null>(null);
  const [data, setData] = useState<Paginated<Track> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Bumped to refetch the list and library (after a delete, or "Try again").
  const [reloadKey, setReloadKey] = useState(0);
  const playlists = useOwnPlaylists(reloadKey);

  // Filter options.
  useEffect(() => {
    let cancelled = false;
    getLibrary()
      .then((lib) => !cancelled && setLibrary(lib))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    listTracks({ search: urlSearch, artist, playlist, type, sort, page, per_page: PER_PAGE }, { signal: controller.signal })
      .then((res) => {
        setData(res);
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof ApiError ? err.message : "Couldn't load tracks.");
        setLoading(false);
      });
    return () => controller.abort();
  }, [urlSearch, artist, playlist, type, sort, page, reloadKey]);

  const replaceTrack = useCallback((updated: Track) => {
    setData((d) => d && { ...d, results: d.results.map((t) => (t.id === updated.id ? updated : t)) });
  }, []);

  const onDeleted = useCallback((deleted: Track) => {
    setData((d) => d && { ...d, results: d.results.filter((t) => t.id !== deleted.id) });
    setReloadKey((k) => k + 1);
  }, []);

  // One object for every row, so the memoized rows skip re-rendering when
  // only this page's own state (e.g. the search box) changes.
  const trackMenu = useMemo(() => ({ playlists, onTrackChange: replaceTrack, onDeleted }), [playlists, replaceTrack, onDeleted]);

  const filtered = !!(urlSearch || artist || playlist || type);
  const clearFilters = () => {
    setSearchInput('');
    updateParams({ search: '', artist: '', playlist: '', type: '' });
    moveFocus('.filters-toggle');
  };

  let list;
  if (!data) {
    list = loading && <RowsSkeleton />;
  } else if (!data.results.length) {
    list = filtered ? (
      <EmptyState
        icon="fa-filter"
        title="No tracks match"
        actions={
          <button type="button" className="btn btn-secondary" onClick={clearFilters}>
            {!(artist || playlist || type) ? 'Clear search' : urlSearch ? 'Clear search and filters' : 'Clear filters'}
          </button>
        }
      />
    ) : (
      <EmptyState
        icon="fa-music"
        title="No tracks yet"
        actions={
          <Link to="/upload/" className="btn btn-primary">
            Upload a track
          </Link>
        }
      />
    );
  } else {
    list = (
      <>
        <div className={`track-list${loading ? ' is-refreshing' : ''}`} id="track-list-container">
          {data.results.map((track) => (
            <TrackRow key={track.id} track={track} showLastPlayed={sort === 'last_played'} menu={trackMenu} />
          ))}
        </div>
        <Pagination
          page={data.page}
          numPages={data.num_pages}
          hasPrevious={data.has_previous}
          hasNext={data.has_next}
          hrefFor={(p) => pageHref(searchParams, p)}
        />
      </>
    );
  }

  return (
    <>
      <div className="page-head">
        <h1>
          Tracks{' '}
          {data && <small className="text-muted fs-6 fw-normal tabular">{data.count}</small>}
        </h1>
        <Link to="/upload/" className="btn btn-primary">
          <i className="fas fa-arrow-up-from-bracket me-2" aria-hidden="true"></i>Upload
        </Link>
      </div>

      <FilterBar
        search={<SearchBox id="title-search-input" label="Search tracks" value={searchInput} onChange={setSearchInput} />}
        activeCount={[type, artist, playlist].filter(Boolean).length}
        onClear={() => updateParams({ artist: '', playlist: '', type: '' })}
      >
        <TypeFilter value={type} onChange={(t) => updateParams({ type: t })} />
        <SelectFilter id="artist-filter" label="Artist" value={artist} onChange={(v) => updateParams({ artist: v })}>
          <option value="">All artists</option>
          {library?.artists
            .filter((a) => a)
            .map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          {/* Keep a filter from the URL selectable before the library loads. */}
          {artist && !library?.artists.includes(artist) && <option value={artist}>{artist}</option>}
        </SelectFilter>
        <SelectFilter id="playlist-filter" label="Playlist" value={playlist} onChange={(v) => updateParams({ playlist: v })}>
          <option value="">All playlists</option>
          {library?.playlists.map((p) => (
            <option key={p.id} value={String(p.id)}>
              {p.name}
            </option>
          ))}
          {playlist && !library?.playlists.some((p) => String(p.id) === playlist) && <option value={playlist}>Playlist {playlist}</option>}
        </SelectFilter>
        <SelectFilter id="sort-select" label="Sort by" value={sort} onChange={(v) => updateParams({ sort: v === DEFAULT_SORT ? '' : v })}>
          <option value="last_played">Last played</option>
          <option value="name">Name</option>
          <option value="last_modified">Date modified</option>
        </SelectFilter>
        <TranscriptSearch onPick={playHit} />
      </FilterBar>

      {error && <ErrorAlert message={error} onRetry={() => setReloadKey((k) => k + 1)} />}
      {list}
    </>
  );
}
