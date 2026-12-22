// Search everything at once: playlists (albums, shows, books), artists,
// tracks and the words spoken in transcripts. The query lives in the URL.
// Before typing, it is a way to browse by type or artist.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { getLibrary, listPlaylistsPage, listTracks, searchTranscripts } from '../api/endpoints';
import type { PlaylistSummary, Track, TranscriptSearchHit } from '../api/types';
import { PlaylistCard } from '../components/MediaCards';
import { EmptyState, ErrorAlert, RowsSkeleton, SearchBox } from '../components/PageParts';
import TranscriptHits from '../components/TranscriptHits';
import TrackRow from '../components/tracks/TrackRow';
import { TRACK_TYPES } from '../lib/media';
import { useOwnPlaylists } from '../lib/useOwnPlaylists';
import { usePlayHit } from '../lib/usePlayHit';
import { useUrlFilters } from '../lib/useUrlFilters';
import { artistTracksHref } from '../player/ArtistLink';

const TRACK_LIMIT = 10;
const PLAYLIST_LIMIT = 12;
const ARTIST_LIMIT = 8;
/** Artists offered while browsing. */
const BROWSE_ARTISTS = 40;
/** The server searches transcripts from this many characters on. */
const MIN_TRANSCRIPT_QUERY = 2;

interface Results {
  query: string;
  playlists: PlaylistSummary[];
  playlistCount: number;
  tracks: Track[];
  trackCount: number;
  hits: TranscriptSearchHit[];
}

export default function SearchPage() {
  const { urlSearch, searchInput, setSearchInput } = useUrlFilters();
  const query = urlSearch.trim();
  const playlists = useOwnPlaylists();
  const playHit = usePlayHit();
  const [artists, setArtists] = useState<string[]>([]);
  const [results, setResults] = useState<Results | null>(null);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    getLibrary()
      .then((lib) => !cancelled && setArtists(lib.artists.filter(Boolean)))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!query) {
      setResults(null);
      return;
    }
    const controller = new AbortController();
    const opts = { signal: controller.signal };
    setFailed(false);
    Promise.all([
      listPlaylistsPage({ search: query, per_page: PLAYLIST_LIMIT }, opts),
      listTracks({ search: query, per_page: TRACK_LIMIT }, opts),
      // Transcripts are an extra: the rest shows without them.
      query.length >= MIN_TRANSCRIPT_QUERY ? searchTranscripts(query, {}, opts).catch(() => []) : [],
    ])
      .then(([pls, tracks, hits]) =>
        setResults({
          query,
          playlists: pls.results,
          playlistCount: pls.count,
          tracks: tracks.results,
          trackCount: tracks.count,
          hits,
        }),
      )
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [query, reloadKey]);

  const editTracks = useCallback(
    (edit: (tracks: Track[]) => Track[]) => setResults((r) => r && { ...r, tracks: edit(r.tracks) }),
    [],
  );
  const menu = useMemo(
    () => ({
      playlists,
      onTrackChange: (t: Track) => editTracks((list) => list.map((x) => (x.id === t.id ? t : x))),
      onDeleted: (t: Track) => editTracks((list) => list.filter((x) => x.id !== t.id)),
    }),
    [playlists, editTracks],
  );

  const matchingArtists = query
    ? artists.filter((a) => a.toLowerCase().includes(query.toLowerCase())).slice(0, ARTIST_LIMIT)
    : artists.slice(0, BROWSE_ARTISTS);
  const artistChips = matchingArtists.length > 0 && (
    <section className="section">
      <div className="section-head">
        <h2>Artists and authors</h2>
      </div>
      <div className="d-flex flex-wrap gap-2">
        {matchingArtists.map((a) => (
          <Link key={a} className="chip" to={artistTracksHref(a)}>
            {a}
          </Link>
        ))}
      </div>
    </section>
  );

  let body;
  if (!query) {
    body = (
      <>
        <section className="section">
          <div className="section-head">
            <h2>Browse</h2>
          </div>
          <div className="d-flex flex-wrap gap-2">
            {TRACK_TYPES.map((t) => (
              <Link key={t.value} className="btn btn-secondary btn-lg fs-6" to={`/playlists/?kind=${t.value}`}>
                <i className={`fas ${t.icon} me-2`} aria-hidden="true"></i>
                {t.plural}
              </Link>
            ))}
          </div>
        </section>
        {artistChips}
      </>
    );
  } else if (failed) {
    body = <ErrorAlert message="The search didn't go through." onRetry={() => setReloadKey((k) => k + 1)} />;
  } else if (!results) {
    body = <RowsSkeleton />;
  } else if (!results.playlists.length && !results.tracks.length && !results.hits.length && !matchingArtists.length) {
    body = (
      <EmptyState icon="fa-magnifying-glass" title={`Nothing matches “${results.query}”`}>
        Check the spelling, or try fewer words.
      </EmptyState>
    );
  } else {
    const all = new URLSearchParams({ search: results.query });
    body = (
      <div className={results.query !== query ? 'is-refreshing' : undefined}>
        {results.playlists.length > 0 && (
          <section className="section">
            <div className="section-head">
              <h2>Playlists</h2>
              {results.playlistCount > results.playlists.length && <Link to={`/playlists/?${all}`}>Show all {results.playlistCount}</Link>}
            </div>
            <div className="shelf">
              {results.playlists.map((p) => (
                <PlaylistCard key={p.id} playlist={p} />
              ))}
            </div>
          </section>
        )}
        {artistChips}
        {results.tracks.length > 0 && (
          <section className="section">
            <div className="section-head">
              <h2>Tracks</h2>
              {results.trackCount > results.tracks.length && <Link to={`/tracks/?${all}`}>Show all {results.trackCount}</Link>}
            </div>
            <div className="track-list">
              {results.tracks.map((t) => (
                <TrackRow key={t.id} track={t} menu={menu} />
              ))}
            </div>
          </section>
        )}
        {results.hits.length > 0 && (
          <section className="section">
            <div className="section-head">
              <h2>Said in transcripts</h2>
            </div>
            <TranscriptHits hits={results.hits} query={results.query} onPick={playHit} />
          </section>
        )}
      </div>
    );
  }

  return (
    <>
      <div className="page-head">
        <h1>Search</h1>
      </div>
      <form role="search" className="mb-4 d-flex" onSubmit={(e) => e.preventDefault()}>
        <SearchBox id="global-search" label="Titles, artists, or words from a transcript" value={searchInput} onChange={setSearchInput} autoFocus={!query} />
      </form>
      {body}
    </>
  );
}
