// Home: pick up where you left off, then shelves of what was played or added
// last. A new library gets a short introduction instead.

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { getHome } from '../api/endpoints';
import type { HomeFeed, PlaylistSummary, Track } from '../api/types';
import { ContinueCard, PlaylistCard, TrackCard } from '../components/MediaCards';
import { CardsSkeleton, EmptyState, ErrorAlert } from '../components/PageParts';
import { usePlayer } from '../player/context';

/** How many "Continue listening" cards show before the shelves. */
const CONTINUE_LIMIT = 6;

function Section({ title, to, children }: { title: string; to?: string; children: ReactNode }) {
  return (
    <section className="section">
      <div className="section-head">
        <h2>{title}</h2>
        {to && (
          <Link to={to} aria-label={`Show all: ${title}`}>
            Show all
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

function PlaylistShelf({ title, to, playlists }: { title: string; to: string; playlists: PlaylistSummary[] }) {
  if (!playlists.length) return null;
  return (
    <Section title={title} to={to}>
      <div className="shelf">
        {playlists.map((p) => (
          <PlaylistCard key={p.id} playlist={p} />
        ))}
      </div>
    </Section>
  );
}

export default function HomePage() {
  const { playTrack } = usePlayer();
  const [home, setHome] = useState<HomeFeed | null>(null);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    getHome({ signal: controller.signal })
      .then(setHome)
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [reloadKey]);

  const play = useCallback((track: Track) => playTrack(track), [playTrack]);

  if (!home) {
    return (
      <>
        <div className="page-head">
          <h1>Home</h1>
        </div>
        {failed ? (
          <>
            <ErrorAlert message="Your library can't be reached right now." onRetry={() => setReloadKey((k) => k + 1)} />
            <p>
              Tracks saved on this device are in <Link to="/downloads/">Downloads</Link>.
            </p>
          </>
        ) : (
          <CardsSkeleton shelf />
        )}
      </>
    );
  }

  const trackShelf = (title: string, to: string, tracks: Track[]) =>
    tracks.length > 0 && (
      <Section title={title} to={to}>
        <div className="shelf">
          {tracks.map((t) => (
            <TrackCard key={t.id} track={t} onPlay={play} />
          ))}
        </div>
      </Section>
    );

  const empty = !Object.values(home).some((list) => (list as unknown[]).length > 0);
  // "Recently added" repeats "Recently played" in a small library.
  const recent = new Set(home.recent_playlists.map((p) => p.id));
  const added = home.new_playlists.filter((p) => !recent.has(p.id));

  return (
    <>
      <div className="page-head">
        <h1>Home</h1>
        {!empty && (
          <Link to="/playlists/upload/" className="btn btn-secondary">
            <i className="fas fa-arrow-up-from-bracket me-2" aria-hidden="true"></i>Upload
          </Link>
        )}
      </div>
      {empty && (
        <EmptyState
          icon="fa-headphones"
          title="Your library is empty"
          actions={
            <>
              <Link to="/playlists/upload/" className="btn btn-primary">
                Upload an album or audiobook
              </Link>
              <Link to="/upload/" className="btn btn-secondary">
                Upload one track
              </Link>
            </>
          }
        >
          Add your own music, podcasts and audiobooks. An .m4b audiobook is split into chapters for you, and spoken audio
          remembers where you stopped, on every device.
        </EmptyState>
      )}
      {home.continue_listening.length > 0 && (
        <Section title="Continue listening">
          <div className="continue-grid">
            {home.continue_listening.slice(0, CONTINUE_LIMIT).map((item) => (
              <ContinueCard key={item.track.id} item={item} />
            ))}
          </div>
        </Section>
      )}
      <PlaylistShelf title="Recently played" to="/playlists/" playlists={home.recent_playlists} />
      <PlaylistShelf title="Audiobooks" to="/playlists/?kind=audiobook" playlists={home.audiobooks} />
      {trackShelf('New episodes', '/tracks/?type=podcast&sort=last_modified', home.new_episodes)}
      {trackShelf('Songs you played', '/tracks/?type=song', home.recent_songs)}
      <PlaylistShelf title="Recently added" to="/playlists/?sort=last_modified" playlists={added} />
    </>
  );
}
