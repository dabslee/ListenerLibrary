// Full-screen player (port of player/play_focus.html): large artwork and
// controls, plus the current track's transcript when it has one, with the
// current line highlighted and followed, click-to-seek and search.

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { getTranscriptSegments } from '../api/endpoints';
import type { TranscriptSegment } from '../api/types';
import ArtistLink from '../player/ArtistLink';
import { usePlayer, usePlayerTime } from '../player/context';
import { RemoteDeviceNote, SeekBar, SpeedSelect } from '../player/Controls';
import { cleanIconUrl } from '../player/logic';
import { activeSegmentIndex, matchesTerm, splitHighlight } from '../player/transcript';

const TRANSCRIPT_CSS = `
.transcript-line {
    cursor: pointer;
    padding: 4px 8px;
    border-radius: 4px;
    transition: background-color 0.2s;
    color: var(--bs-body-color);
    opacity: 0.7;
}
.transcript-line:hover {
    background-color: rgba(0,0,0,0.05);
    opacity: 1;
}
.transcript-line.active {
    background-color: rgba(13, 110, 253, 0.2);
    color: var(--bs-primary);
    font-weight: bold;
    opacity: 1;
}
.transcript-line.past {
    opacity: 0.5;
}
.highlight-match {
    background-color: yellow;
    color: black;
}
`;

/** Square artwork with a "No Art" placeholder until (or unless) the image loads. */
function Artwork({ url }: { url: string }) {
  const [loaded, setLoaded] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const showImage = !!url && loaded === url && failed !== url;
  return (
    <div
      className="rounded d-flex flex-column align-items-center justify-content-center w-100"
      style={{
        aspectRatio: '1 / 1',
        width: '100%',
        overflow: 'hidden',
        margin: '0 auto',
        backgroundColor: 'rgba(255,255,255,0.1)',
      }}
    >
      {url && failed !== url && (
        <img
          id="player-icon"
          src={url}
          alt="Album artwork"
          className={`img-fluid rounded w-100${showImage ? '' : ' d-none'}`}
          style={{ aspectRatio: '1 / 1', objectFit: 'cover', width: '100%', height: '100%', maxWidth: 400 }}
          onLoad={() => setLoaded(url)}
          onError={() => setFailed(url)}
        />
      )}
      {!showImage && (
        <div id="player-art-placeholder" className="text-muted small text-uppercase text-center" style={{ letterSpacing: '0.3em' }}>
          No Art
        </div>
      )}
    </div>
  );
}

/** Center line `index` in the scrollable transcript. */
function scrollToLine(container: HTMLElement | null, index: number) {
  const line = container?.querySelector<HTMLElement>(`[data-index="${index}"]`);
  if (!container || !line) return;
  const elementTop = line.offsetTop - container.offsetTop;
  container.scrollTo({ top: elementTop - container.clientHeight / 2 + line.clientHeight / 2, behavior: 'smooth' });
}

/**
 * Follows playback time (about 4 times a second) and reports the active
 * line only when it changes, so the transcript itself doesn't re-render
 * on every timeupdate.
 */
function ActiveLineWatcher({
  segments,
  onChange,
}: {
  segments: readonly TranscriptSegment[];
  onChange: (index: number) => void;
}) {
  const { position } = usePlayerTime();
  const index = useMemo(() => activeSegmentIndex(segments, position), [segments, position]);
  useEffect(() => onChange(index), [index, onChange]);
  return null;
}

type LineState = '' | ' active' | ' past';

/** One transcript line; memoized, so only lines whose props change re-render. */
const TranscriptLine = memo(function TranscriptLine({
  segment,
  index,
  state,
  term,
  onJump,
}: {
  segment: TranscriptSegment;
  index: number;
  state: LineState;
  term: string;
  onJump: (segment: TranscriptSegment) => void;
}) {
  const hidden = !!term && !matchesTerm(segment.text, term);
  return (
    <div
      data-index={index}
      className={`transcript-line${state}${hidden ? ' d-none' : ''}`}
      role="button"
      tabIndex={0}
      onClick={() => onJump(segment)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          // Space would otherwise scroll the transcript.
          e.preventDefault();
          onJump(segment);
        }
      }}
    >
      {term
        ? splitHighlight(segment.text, term).map((part, j) =>
            part.match ? (
              <span key={j} className="highlight-match">
                {part.text}
              </span>
            ) : (
              part.text
            ),
          )
        : segment.text}
    </div>
  );
});

/** Transcript card for one track (remounted per track, so search and auto-scroll reset). */
function TranscriptPanel({ trackId }: { trackId: number }) {
  const { seek, play } = usePlayer();
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [query, setQuery] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [activeIndex, setActiveIndex] = useState(-1);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    getTranscriptSegments(trackId, { signal: ctrl.signal })
      .then((data) => setSegments(data.status === 'success' ? data.transcript : []))
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        // Unavailable (no transcript, not the owner, offline): the panel stays hidden.
        console.error('Failed to load transcript', err);
        setSegments([]);
      });
    return () => ctrl.abort();
  }, [trackId]);

  const term = query.toLowerCase();

  // Follow the current line while auto-scroll is on.
  useEffect(() => {
    if (autoScroll && activeIndex >= 0) scrollToLine(contentRef.current, activeIndex);
  }, [autoScroll, activeIndex]);

  // Searching jumps to the first match (auto-scroll is switched off in onSearch).
  useEffect(() => {
    if (!term) return;
    const first = segments.findIndex((s) => matchesTerm(s.text, term));
    if (first >= 0) scrollToLine(contentRef.current, first);
  }, [term, segments]);

  const jumpTo = useCallback(
    (segment: TranscriptSegment) => {
      seek(segment.start);
      play();
      setAutoScroll(true);
    },
    [seek, play],
  );

  // Rebuilt only when the active line, the search or the segments change.
  const lines = useMemo(
    () =>
      segments.map((segment, i) => (
        <TranscriptLine
          key={i}
          segment={segment}
          index={i}
          state={i === activeIndex ? ' active' : i < activeIndex ? ' past' : ''}
          term={term}
          onJump={jumpTo}
        />
      )),
    [segments, activeIndex, term, jumpTo],
  );

  if (!segments.length) return null;

  const onSearch = (value: string) => {
    setQuery(value);
    const t = value.toLowerCase();
    if (t && segments.some((s) => matchesTerm(s.text, t))) setAutoScroll(false);
  };

  return (
    <div className="col-lg-5 mt-4 mt-lg-0" id="transcript-container">
      <ActiveLineWatcher segments={segments} onChange={setActiveIndex} />
      <div className="card h-100">
        <div className="card-header d-flex justify-content-between align-items-center">
          <h5 className="mb-0">Transcript</h5>
          <button
            type="button"
            className={`btn btn-sm ${autoScroll ? 'btn-primary' : 'btn-outline-secondary'}`}
            id="transcript-auto-scroll-btn"
            title="Toggle Auto-Scroll"
            aria-pressed={autoScroll}
            onClick={() => setAutoScroll((on) => !on)}
          >
            <i className="fas fa-sync-alt"></i>
          </button>
        </div>
        <div className="card-body p-0 d-flex flex-column" style={{ height: 500 }}>
          <div className="p-2 border-bottom">
            <input
              type="text"
              id="transcript-search"
              className="form-control form-control-sm"
              placeholder="Search transcript..."
              value={query}
              onChange={(e) => onSearch(e.target.value)}
            />
          </div>
          <div id="transcript-content" ref={contentRef} className="overflow-auto p-3 flex-grow-1" style={{ scrollBehavior: 'smooth' }}>
            {lines}
          </div>
          {!autoScroll && (
            <button
              type="button"
              id="scroll-to-current-btn"
              className="btn btn-sm btn-primary m-2 position-absolute"
              style={{ bottom: 10, right: 20, zIndex: 10 }}
              onClick={() => setAutoScroll(true)}
            >
              Sync to Audio
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default function FocusPlayerPage() {
  const player = usePlayer();
  const { currentTrack: track, playlist, isPlaying, shuffle } = player;

  return (
    <div
      className="d-flex flex-column flex-grow-1 justify-content-center align-items-center text-center w-100 p-4"
      style={{ maxWidth: '100%', margin: '0 auto' }}
    >
      <style>{TRANSCRIPT_CSS}</style>
      <div className="row w-100 justify-content-center">
        {/* Player column */}
        <div className="col-lg-6 d-flex flex-column align-items-center">
          <div className="w-100 p-3" style={{ maxWidth: 400 }}>
            <Artwork key={track?.id ?? 'none'} url={cleanIconUrl(track?.icon_url)} />
          </div>

          <div className="w-100" style={{ maxWidth: 600 }}>
            {playlist && (
              <div id="player-playlist-info" className="text-secondary small">
                <i className="fas fa-headphones me-1"></i>{' '}
                <Link
                  id="player-playlist-name"
                  className="player-playlist-link fw-bold"
                  to={`/playlists/${playlist.id}/`}
                  title="Go to playlist"
                >
                  {playlist.name}
                </Link>
              </div>
            )}
            <h2 id="player-track-name" className="fw-semibold mb-1">
              {track ? track.name : 'No track selected'}
            </h2>
            <p className="text-muted fst-italic mb-4">
              By:{' '}
              <span id="player-track-artist">
                <ArtistLink artist={track?.artist} />
              </span>
            </p>
            <RemoteDeviceNote className="text-muted small mb-3" />

            <div className="w-100">
              <div className="d-flex justify-content-between text-muted small mb-1 gap-2">
                <SeekBar rangeClassName="form-range" />
              </div>
            </div>

            <div className="d-flex flex-column gap-4 w-100 mt-2">
              <div className="d-flex flex-column">
                <div className="d-flex justify-content-center align-items-center gap-1">
                  {playlist && (
                    <button
                      id="prev-track-btn"
                      className="btn btn-primary"
                      type="button"
                      title="Previous track"
                      disabled={!player.hasPrev}
                      onClick={player.prev}
                    >
                      <i className="fas fa-step-backward"></i>
                    </button>
                  )}
                  <button id="skip-back-btn" className="btn btn-primary" type="button" title="Skip back 15s" onClick={() => player.skip(-15)}>
                    <i className="fas fa-backward"></i>
                  </button>
                  <button
                    id="play-pause-btn"
                    className="btn btn-primary rounded-circle d-flex align-items-center justify-content-center fs-4"
                    type="button"
                    title="Play / Pause"
                    style={{ width: 64, height: 64 }}
                    onClick={player.togglePlay}
                  >
                    <i className={isPlaying ? 'fas fa-pause' : 'fas fa-play'}></i>
                  </button>
                  <button id="skip-forward-btn" className="btn btn-primary" type="button" title="Skip forward 15s" onClick={() => player.skip(15)}>
                    <i className="fas fa-forward"></i>
                  </button>
                  {playlist && (
                    <button
                      id="next-track-btn"
                      className="btn btn-primary"
                      type="button"
                      title="Next track"
                      disabled={!player.hasNext}
                      onClick={player.next}
                    >
                      <i className="fas fa-step-forward"></i>
                    </button>
                  )}
                </div>
                <div className="align-items-center mt-2">
                  {playlist && (
                    <>
                      <button
                        id="shuffle-btn"
                        className={`btn ${shuffle ? 'btn-primary active' : 'btn-secondary'}`}
                        type="button"
                        title="Shuffle"
                        aria-pressed={shuffle}
                        onClick={player.toggleShuffle}
                      >
                        <i className="fas fa-random"></i>
                      </button>{' '}
                    </>
                  )}
                  <SpeedSelect
                    className="btn btn-secondary"
                    style={{
                      height: 'calc(2.375rem)', // matches .btn height
                      padding: '0 0.2rem',
                      lineHeight: 1.5,
                      textAlign: 'center',
                      appearance: 'none',
                    }}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>

        {track && <TranscriptPanel key={track.id} trackId={track.id} />}
      </div>
    </div>
  );
}
