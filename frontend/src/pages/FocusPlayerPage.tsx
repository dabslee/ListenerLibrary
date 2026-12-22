// Full-screen player: large artwork and controls, the current track's
// transcript when it has one (the current line highlighted and followed,
// click-to-seek and search), and what plays next or a book's chapters.
// It is a sheet over the page it was opened from (lib/pageCover.ts).

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { getTranscriptSegments } from '../api/endpoints';
import type { TranscriptSegment } from '../api/types';
import AppBackground from '../components/AppBackground';
import { useAppModals } from '../components/AppModals';
import CoverArt from '../components/CoverArt';
import { PageErrorBoundary } from '../components/ErrorBoundary';
import { EmptyState } from '../components/PageParts';
import { useCoverTint } from '../lib/coverColor';
import { formatLong } from '../lib/format';
import { isSpoken } from '../lib/media';
import { useDragDown } from '../lib/useDragDown';
import { useGoBack } from '../lib/useGoBack';
import { scrollBehavior } from '../lib/focus';
import { OfflineNotice } from '../offline/OfflineBanner';
import ArtistLink from '../player/ArtistLink';
import { usePlayer, usePlayerTime, useSleepTimerControls } from '../player/context';
import { RemoteDeviceNote, SeekBar, SpeedSelect, Transport, useSleepActive } from '../player/Controls';
import { cleanIconUrl, formatCountdown } from '../player/logic';
import { QueueList } from '../player/Queue';
import { activeSegmentIndex, matchesTerm, splitHighlight } from '../player/transcript';

/** Center line `index` in the scrollable transcript. */
function scrollToLine(container: HTMLElement | null, index: number, behavior: ScrollBehavior = scrollBehavior()) {
  const line = container?.querySelector<HTMLElement>(`[data-index="${index}"]`);
  if (!container || !line) return;
  container.scrollTo({ top: line.offsetTop - container.clientHeight / 2 + line.clientHeight / 2, behavior });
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
      aria-current={state === ' active' ? 'true' : undefined}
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

const NO_SEGMENTS: TranscriptSegment[] = [];

/** The track's transcript lines; [] until loaded, and when there is none. */
function useTranscript(trackId: number | undefined): TranscriptSegment[] {
  const [loaded, setLoaded] = useState<{ id: number; segments: TranscriptSegment[] } | null>(null);
  useEffect(() => {
    if (trackId === undefined) return;
    const ctrl = new AbortController();
    getTranscriptSegments(trackId, { signal: ctrl.signal })
      .then((data) => setLoaded({ id: trackId, segments: data.status === 'success' ? data.transcript : [] }))
      .catch((err) => {
        // Unavailable (no transcript, not the owner, offline): nothing to show.
        if (!ctrl.signal.aborted) console.error('Failed to load transcript', err);
      });
    return () => ctrl.abort();
  }, [trackId]);
  return loaded && loaded.id === trackId ? loaded.segments : NO_SEGMENTS;
}

/** Scrolling the transcript this far by hand stops following it; less is a
 * tap that wasn't quite still. */
const UNFOLLOW_PX = 24;
/** Scrolling that goes on after a finger lifts or a wheel stops (momentum). */
const MANUAL_SCROLL_TAIL_MS = 1000;

/** One track's transcript (remounted per track, so search and following reset). */
function TranscriptView({ segments }: { segments: TranscriptSegment[] }) {
  const { seek, play } = usePlayer();
  const [query, setQuery] = useState('');
  const [following, setFollowing] = useState(true);
  const [activeIndex, setActiveIndex] = useState(-1);
  const contentRef = useRef<HTMLDivElement>(null);
  const term = query.toLowerCase();
  /**
   * The listener's own scrolling: a finger on the transcript, or a wheel
   * turning (until `until`), and how far it was scrolled when that began.
   * Only scrolling it actually moves by UNFOLLOW_PX stops following: a tap,
   * or dragging the sheet down to close it, moves a finger but not the text.
   */
  const manual = useRef<{ top: number; touching: boolean; until: number } | null>(null);
  /** Schedules the catch-up once a manual scroll is over (set by the effect below). */
  const manualEnded = useRef<(() => void) | null>(null);
  const inManualScroll = () => {
    const m = manual.current;
    return !!m && (m.touching || performance.now() < m.until);
  };

  // Read by the catch-up below, which runs outside a render.
  const followingRef = useRef(following);
  const activeIndexRef = useRef(activeIndex);
  useEffect(() => {
    followingRef.current = following;
    activeIndexRef.current = activeIndex;
  });
  /** Put the current line in view now, if following and nobody is scrolling. */
  const catchUp = useCallback((behavior?: ScrollBehavior) => {
    if (followingRef.current && activeIndexRef.current >= 0 && !inManualScroll()) {
      scrollToLine(contentRef.current, activeIndexRef.current, behavior);
    }
  }, []);

  // Keep the current line in view until the listener scrolls or searches.
  // Not while they have a finger on it or are scrolling: that would move the
  // text under them (and read as their own scrolling).
  useEffect(() => {
    if (following && activeIndex >= 0 && !inManualScroll()) scrollToLine(contentRef.current, activeIndex);
  }, [following, activeIndex]);

  // Locking the phone or leaving the app: the touch that was under way may
  // never report its end (which would hold off following for good), and a
  // scroll made while the page was hidden may not have happened. Coming back
  // jumps straight to the current line.
  useEffect(() => {
    let tail: ReturnType<typeof setTimeout> | undefined;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        manual.current = null;
        return;
      }
      catchUp('auto');
    };
    const onPageShow = () => catchUp('auto');
    // Line changes skipped during a manual scroll that didn't stop following.
    const onManualEnd = () => {
      clearTimeout(tail);
      tail = setTimeout(() => catchUp(), MANUAL_SCROLL_TAIL_MS + 50);
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onPageShow);
    manualEnded.current = onManualEnd;
    return () => {
      clearTimeout(tail);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onPageShow);
      manualEnded.current = null;
    };
  }, [catchUp]);

  // Searching jumps to the first match (following stops in onSearch).
  useEffect(() => {
    if (!term) return;
    const first = segments.findIndex((s) => matchesTerm(s.text, term));
    if (first >= 0) scrollToLine(contentRef.current, first);
  }, [term, segments]);

  const jumpTo = useCallback(
    (segment: TranscriptSegment) => {
      seek(segment.start);
      play();
      setFollowing(true);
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

  const onSearch = (value: string) => {
    setQuery(value);
    const t = value.toLowerCase();
    if (t && segments.some((s) => matchesTerm(s.text, t))) setFollowing(false);
  };
  const stopFollowing = () => setFollowing(false);
  const beginManual = (touching: boolean) => {
    const el = contentRef.current;
    if (!el) return;
    // A wheel keeps turning: measure from where this burst of it began.
    if (touching || !inManualScroll()) manual.current = { top: el.scrollTop, touching, until: 0 };
    manual.current!.touching ||= touching;
    manual.current!.until = performance.now() + MANUAL_SCROLL_TAIL_MS;
    if (!touching) manualEnded.current?.();
  };
  const endTouch = () => {
    if (!manual.current) return;
    manual.current.touching = false;
    manual.current.until = performance.now() + MANUAL_SCROLL_TAIL_MS;
    manualEnded.current?.();
  };
  const onScroll = () => {
    const el = contentRef.current;
    if (el && manual.current && inManualScroll() && Math.abs(el.scrollTop - manual.current.top) > UNFOLLOW_PX) {
      stopFollowing();
    }
  };

  return (
    <div className="focus-panel-body" id="transcript-container">
      <ActiveLineWatcher segments={segments} onChange={setActiveIndex} />
      <div className="px-3 pt-3">
        <input
          type="search"
          id="transcript-search"
          className="form-control form-control-sm"
          placeholder="Search transcript"
          aria-label="Search transcript"
          value={query}
          onChange={(e) => onSearch(e.target.value)}
        />
      </div>
      {term && !segments.some((s) => matchesTerm(s.text, term)) && (
        <div className="text-muted small px-3 pt-2" role="status">
          No results
        </div>
      )}
      <div id="transcript-content" ref={contentRef} className="transcript-scroll"
        onWheel={() => beginManual(false)}
        onTouchStart={() => beginManual(true)}
        onTouchEnd={endTouch}
        onTouchCancel={endTouch}
        onScroll={onScroll}
        // Moving through the lines with the keyboard, too.
        onKeyDown={(e) => ['Tab', 'PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown'].includes(e.key) && stopFollowing()}
        onFocus={(e) => {
          if (e.target.matches(':focus-visible') && Number(e.target.dataset.index) !== activeIndex) stopFollowing();
        }}
      >
        {lines}
      </div>
      {!following && (
        <button type="button" id="scroll-to-current-btn" className="btn btn-sm btn-primary" onClick={() => setFollowing(true)}>
          Jump to current line
        </button>
      )}
    </div>
  );
}

type Tab = 'transcript' | 'queue';

function PanelTab({ tab, selected, onSelect, children }: { tab: Tab; selected: boolean; onSelect: (tab: Tab) => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      className="panel-tab"
      aria-selected={selected}
      tabIndex={selected ? 0 : -1}
      onClick={() => onSelect(tab)}
      onKeyDown={(e) => {
        const step = { ArrowLeft: 'previousElementSibling', ArrowRight: 'nextElementSibling' }[e.key] as 'nextElementSibling' | undefined;
        const other = step && (e.currentTarget[step] as HTMLElement | null);
        if (!other) return;
        e.preventDefault();
        other.focus();
        other.click();
      }}
    >
      {children}
    </button>
  );
}

/** "Chapter 5 of 61 · 3 hr 2 min left in book", or an episode's time left at the chosen speed. */
function TimeLeft() {
  const { currentTrack, playlist, queue, queueIndex, playbackRate } = usePlayer();
  const { position, duration } = usePlayerTime();
  if (!currentTrack || !isSpoken(currentTrack.type) || duration <= 0) return null;
  let left = duration - position;
  let prefix = '';
  let suffix = ' left';
  if (currentTrack.type === 'audiobook' && playlist && queue[queueIndex]?.id === currentTrack.id && queue.length > 1) {
    left += queue.slice(queueIndex + 1).reduce((total, t) => total + (t.duration || 0), 0);
    prefix = `Chapter ${queueIndex + 1} of ${queue.length} · `;
    suffix = ' left in book';
  }
  return (
    <div className="focus-sub small tabular">
      {prefix}
      {formatLong(left / playbackRate)}
      {suffix}
      {playbackRate !== 1 && ` at ${playbackRate}x`}
    </div>
  );
}

function SleepTool() {
  const { openSleepTimer } = useAppModals();
  const { state, stopAtEnd } = useSleepTimerControls();
  const on = useSleepActive();
  return (
    <button type="button" className={`focus-tool${on ? ' on' : ''}`} onClick={openSleepTimer}>
      <i className="fas fa-moon" aria-hidden="true"></i>
      <span className="tabular">{!on ? 'Sleep' : stopAtEnd ? 'At the end' : formatCountdown(state.remainingMs)}</span>
    </button>
  );
}

function Player({ close }: { close: () => void }) {
  const { currentTrack: track, playlist, upNext } = usePlayer();
  const { openBookmarks } = useAppModals();
  const panelRef = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<Tab | null>(null);
  const segments = useTranscript(track?.id);
  const artwork = cleanIconUrl(track?.icon_url);
  const tint = useCoverTint(artwork);

  const isBook = track?.type === 'audiobook' && !!playlist;
  const hasQueue = !!playlist || upNext.length > 0;
  const hasPanel = !!track && (segments.length > 0 || hasQueue);
  const tab: Tab = segments.length > 0 && picked !== 'queue' ? 'transcript' : 'queue';
  const queueLabel = isBook ? 'Chapters' : 'Up next';

  return (
    <main className="focus" style={tint} tabIndex={-1}>
      <div className="focus-top">
        <button type="button" id="close-player-btn" className="icon-btn" title="Close" aria-label="Close the full-screen player" onClick={close}>
          <i className="fas fa-chevron-down" aria-hidden="true"></i>
        </button>
        <div className="focus-from">
          {playlist && (
            <Link className="plain-link" to={`/playlists/${playlist.id}/`} title="Go to playlist">
              {playlist.name}
            </Link>
          )}
        </div>
      </div>

      {!track ? (
        <EmptyState
          isPage
          icon="fa-headphones"
          title="No track selected"
          actions={
            <Link to="/" className="btn btn-primary" replace>
              Go home
            </Link>
          }
        />
      ) : (
        <div className={`focus-body${hasPanel ? ' with-panel' : ''}`}>
          <div className="focus-player">
            <div className="focus-art">
              <CoverArt src={artwork} kind={track.type} />
            </div>
            <div>
              <h1 className="focus-title">
                {track.name}
              </h1>
              <div className="focus-sub">
                <ArtistLink artist={track.artist} linked={track.is_owner !== false} />
              </div>
              <TimeLeft />
              <RemoteDeviceNote />
            </div>
            <SeekBar />
            <Transport />
            <div className="focus-tools">
              <label className="focus-tool">
                <SpeedSelect />
                Speed
              </label>
              <SleepTool />
              <button type="button" className="focus-tool" onClick={openBookmarks}>
                <i className="fas fa-bookmark" aria-hidden="true"></i>
                Bookmark
              </button>
              {hasPanel && (
                <button
                  type="button"
                  className="focus-tool"
                  onClick={() => {
                    setPicked('queue');
                    panelRef.current?.scrollIntoView?.({ behavior: scrollBehavior(), block: 'start' });
                  }}
                >
                  <i className="fas fa-list-ul" aria-hidden="true"></i>
                  {queueLabel}
                </button>
              )}
            </div>
          </div>

          {hasPanel && (
            <section className="focus-panel" ref={panelRef} aria-label={tab === 'transcript' ? 'Transcript' : queueLabel}>
              <div className="focus-panel-head" role="tablist">
                {segments.length > 0 && (
                  <PanelTab tab="transcript" selected={tab === 'transcript'} onSelect={setPicked}>
                    Transcript
                  </PanelTab>
                )}
                <PanelTab tab="queue" selected={tab === 'queue'} onSelect={setPicked}>
                  {queueLabel}
                </PanelTab>
              </div>
              {tab === 'transcript' ? (
                <TranscriptView key={track.id} segments={segments} />
              ) : (
                <div className="focus-panel-body">
                  <div className="overflow-auto px-2 pt-2">
                    <QueueList key={isBook ? playlist.id : 'queue'} chapters={isBook} />
                  </div>
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </main>
  );
}

export default function FocusPlayerPage() {
  const close = useGoBack('/');
  const sheetRef = useRef<HTMLDivElement>(null);
  useDragDown(sheetRef, close);
  // The page underneath stays where it is.
  useLayoutEffect(() => {
    const { classList } = document.documentElement;
    classList.add('sheet-open');
    return () => classList.remove('sheet-open');
  }, []);
  return (
    <div className="focus-sheet" ref={sheetRef}>
      <AppBackground />
      <OfflineNotice />
      <PageErrorBoundary resetKey="">
        <Player close={close} />
      </PageErrorBoundary>
    </div>
  );
}
