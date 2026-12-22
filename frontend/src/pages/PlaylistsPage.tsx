// Playlists (albums, shows, books) the user owns or that are shared with
// them, as covers or as a list: search, type, owner and artist filters,
// sort, pagination and transcript search (a hit plays its playlist from that
// moment). Filters, sort, search and page live in the URL.

import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../api/client';
import { getLibrary, listPlaylistsPage, PLAYLIST_SORTS, type PlaylistOwnerFilter, type PlaylistSort } from '../api/endpoints';
import type { Paginated, PlaylistSummary } from '../api/types';
import CoverArt from '../components/CoverArt';
import { PlaylistCard, playlistSubtitle } from '../components/MediaCards';
import { CardsSkeleton, EmptyState, ErrorAlert, FilterBar, SearchBox, SelectFilter, TypeFilter } from '../components/PageParts';
import TranscriptSearch from '../components/TranscriptSearch';
import Pagination, { pageHref } from '../components/tracks/Pagination';
import { moveFocus } from '../lib/focus';
import { formatAgo, formatDateTime } from '../lib/format';
import { isTrackType } from '../lib/media';
import { usePlayHit } from '../lib/usePlayHit';
import { useUrlFilters } from '../lib/useUrlFilters';

// Most recently played first; picking it leaves `sort` out of the URL.
const DEFAULT_SORT: PlaylistSort = 'last_played';
/** Divides evenly into rows of 2, 3, 4 and 6 covers. */
const PER_PAGE = 24;
const VIEW_KEY = 'll-playlists-view';

type View = 'grid' | 'list';

function useView(): [View, (view: View) => void] {
  const [view, setView] = useState<View>(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid';
    } catch {
      return 'grid';
    }
  });
  return [
    view,
    (next) => {
      setView(next);
      try {
        localStorage.setItem(VIEW_KEY, next);
      } catch {
        /* storage unavailable: for this visit only */
      }
    },
  ];
}

export default function PlaylistsPage() {
  const { searchParams, urlSearch, page, updateParams, searchInput, setSearchInput } = useUrlFilters();
  const playHit = usePlayHit();
  const [view, setView] = useView();
  const ownerParam = searchParams.get('owner');
  const owner: PlaylistOwnerFilter = ownerParam === 'mine' || ownerParam === 'shared' ? ownerParam : '';
  const artist = searchParams.get('artist') ?? '';
  const kindParam = searchParams.get('kind');
  const kind = isTrackType(kindParam) ? kindParam : '';
  const sortParam = searchParams.get('sort') as PlaylistSort | null;
  const sort: PlaylistSort = sortParam && PLAYLIST_SORTS.includes(sortParam) ? sortParam : DEFAULT_SORT;
  const filtered = Boolean(urlSearch || owner || artist || kind);

  const [artists, setArtists] = useState<string[] | null>(null);
  const [data, setData] = useState<Paginated<PlaylistSummary> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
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
    listPlaylistsPage({ search: urlSearch, owner, artist, kind, sort, page, per_page: PER_PAGE }, { signal: controller.signal })
      .then((res) => {
        setData(res);
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof ApiError ? err.message : "Couldn't load playlists.");
        setLoading(false);
      });
    return () => controller.abort();
  }, [urlSearch, owner, artist, kind, sort, page, reloadKey]);

  const clearFilters = () => {
    setSearchInput('');
    updateParams({ search: '', owner: '', artist: '', kind: '' });
    moveFocus('.filters-toggle');
  };

  let list;
  if (!data) {
    list = loading && <CardsSkeleton cards={12} />;
  } else if (!data.results.length) {
    list = filtered ? (
      <EmptyState
        icon="fa-filter"
        title="No playlists match"
        actions={
          <button type="button" className="btn btn-secondary" onClick={clearFilters}>
            {!(kind || owner || artist) ? 'Clear search' : urlSearch ? 'Clear search and filters' : 'Clear filters'}
          </button>
        }
      />
    ) : (
      <EmptyState
        icon="fa-layer-group"
        title="No playlists yet"
        actions={
          <>
            <Link to="/playlists/upload/" className="btn btn-primary">
              Upload an album or audiobook
            </Link>
            <Link to="/playlists/create/" className="btn btn-secondary">
              Create a playlist
            </Link>
          </>
        }
      />
    );
  } else {
    list = (
      <>
        <div id="playlist-list-container" className={`${view === 'grid' ? 'card-grid' : 'track-list'}${loading ? ' is-refreshing' : ''}`}>
          {data.results.map((p) => (view === 'grid' ? <PlaylistCard key={p.id} playlist={p} /> : <PlaylistRow key={p.id} playlist={p} />))}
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
        <h1>Playlists</h1>
        <div className="d-flex align-items-center gap-2">
          <div role="group" aria-label="View" className="d-flex">
            {(['grid', 'list'] as const).map((v) => (
              <button
                key={v}
                type="button"
                className="icon-btn"
                aria-pressed={view === v}
                title={v === 'grid' ? 'Show covers' : 'Show a list'}
                aria-label={v === 'grid' ? 'Show covers' : 'Show a list'}
                onClick={() => setView(v)}
              >
                <i className={`fas ${v === 'grid' ? 'fa-table-cells-large' : 'fa-list'}`} aria-hidden="true"></i>
              </button>
            ))}
          </div>
          <Link to="/playlists/create/" className="btn btn-secondary" aria-label="New playlist">
            <i className="fas fa-plus me-2" aria-hidden="true"></i>
            <span className="btn-label">New</span>
          </Link>
          <Link to="/playlists/upload/" className="btn btn-primary" aria-label="Upload a playlist">
            <i className="fas fa-arrow-up-from-bracket me-2" aria-hidden="true"></i>
            <span className="btn-label">Upload</span>
          </Link>
        </div>
      </div>

      <FilterBar
        search={<SearchBox id="playlist-search-input" label="Search playlists" value={searchInput} onChange={setSearchInput} />}
        activeCount={[kind, owner, artist].filter(Boolean).length}
        onClear={() => updateParams({ owner: '', artist: '', kind: '' })}
      >
        <TypeFilter value={kind} onChange={(k) => updateParams({ kind: k })} />
        <SelectFilter id="owner-filter" label="Owner" value={owner} onChange={(v) => updateParams({ owner: v })}>
          <option value="">Everyone</option>
          <option value="mine">Mine</option>
          <option value="shared">Shared with me</option>
        </SelectFilter>
        <SelectFilter id="playlist-artist-filter" label="Artist" value={artist} onChange={(v) => updateParams({ artist: v })}>
          <option value="">All artists</option>
          {artists?.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
          {/* Keep a filter from the URL selectable before the library loads. */}
          {artist && !artists?.includes(artist) && <option value={artist}>{artist}</option>}
        </SelectFilter>
        <SelectFilter
          id="playlist-sort-select"
          label="Sort by"
          value={sort}
          onChange={(v) => updateParams({ sort: v === DEFAULT_SORT ? '' : v })}
        >
          <option value="last_played">Last played</option>
          <option value="name">Name</option>
          <option value="last_modified">Date modified</option>
        </SelectFilter>
        <TranscriptSearch inPlaylists onPick={playHit} />
      </FilterBar>

      {error && <ErrorAlert message={error} onRetry={() => setReloadKey((k) => k + 1)} />}
      {list}
    </>
  );
}

function PlaylistRow({ playlist: p }: { playlist: PlaylistSummary }) {
  return (
    <div className="track-row" data-playlist-id={p.id}>
      <Link to={`/playlists/${p.id}/`} className="track-body text-decoration-none text-reset pe-2">
        <CoverArt src={p.image_url} kind={p.kind} size={52} />
        <span className="flex-grow-1 min-w-0">
          <span className="track-name d-block">{p.name}</span>
          <span className="track-sub">
            <span className="grow">{playlistSubtitle(p)}</span>
          </span>
        </span>
        {p.last_played && (
          <span className="track-time" title={`Last played ${formatDateTime(p.last_played)}`}>
            {formatAgo(p.last_played)}
          </span>
        )}
      </Link>
    </div>
  );
}
