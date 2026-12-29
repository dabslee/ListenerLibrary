// Full-screen player: large artwork and controls, the current track's
// transcript when it has one (the current line highlighted and followed,
// click-to-seek and search) or the pages of the playlist's EPUB instead, and
// what plays next or a book's segments (its tracks). With an EPUB it can also be an e-reader
// (reader/ReaderView.tsx).
// It is a sheet over the page it was opened from (lib/pageCover.ts).

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { TranscriptSegment } from '../api/types';
import AppBackground from '../components/AppBackground';
import { useAppModals } from '../components/AppModals';
import CoverArt from '../components/CoverArt';
import { ErrorBoundary, PageErrorBoundary } from '../components/ErrorBoundary';
import { EmptyState } from '../components/PageParts';
import { useToast } from '../components/Toasts';
import FriendMarkers, { useFriendPlaces } from '../components/playlists/FriendMarkers';
import { useCoverTint } from '../lib/coverColor';
import { formatLong } from '../lib/format';
import { isSpoken } from '../lib/media';
import { useDragDown } from '../lib/useDragDown';
import { useFollow } from '../lib/useFollow';
import { useGoBack } from '../lib/useGoBack';
import { scrollBehavior } from '../lib/focus';
import { OfflineNotice } from '../offline/OfflineBanner';
import ArtistLink from '../player/ArtistLink';
import BookView from '../player/BookView';
import { usePlayer, usePlayerTime, useSleepTimerControls } from '../player/context';
import { RemoteDeviceNote, SeekBar, SpeedSelect, Transport, useHasOtherDevices, useSleepActive } from '../player/Controls';
import { endJumpBack, offerAudioJumpBack, PositionKeeper } from '../player/jumpBack';
import JumpBackButton from '../player/JumpBackButton';
import { cleanIconUrl, formatCountdown } from '../player/logic';
import { keptTranscript, loadTranscript } from '../player/playerText';
import { QueueList } from '../player/Queue';
import { useScrubbing, useTextTime } from '../player/scrub';
import { activeSegmentIndex, matchesTerm, splitHighlight } from '../player/transcript';
import TranscriptBox from '../player/TranscriptBox';
import { useBook } from '../player/useBook';
// Not loaded when it is needed: the service worker only saves the bundles named
// in index.html for offline, which is when a saved book has to open.
import ReaderView from '../reader/ReaderView';
import { setReaderPrefs, useReaderPrefs } from '../reader/prefs';
import { useGuest } from '../sessions/context';
import SessionStrip from '../sessions/SessionStrip';

/** Center line `index` in the scrollable transcript, or the last one before it that the search shows. */
function scrollToLine(container: HTMLElement | null, index: number, behavior: ScrollBehavior = scrollBehavior()) {
  let line = container?.querySelector<HTMLElement>(`[data-index="${index}"]`);
  while (line?.matches('.d-none')) line = line.previousElementSibling as HTMLElement | null;
  if (!container || !line) return;
  container.scrollTo({ top: line.offsetTop - container.clientHeight / 2 + line.clientHeight / 2, behavior });
}

/**
 * Follows playback time (about 4 times a second) and the seek bar, and
 * reports the active line only when it changes, so the transcript itself
 * doesn't re-render on every timeupdate.
 */
function ActiveLineWatcher({
  segments,
  onChange,
}: {
  segments: readonly TranscriptSegment[];
  onChange: (index: number) => void;
}) {
  const { time } = useTextTime();
  const index = useMemo(() => activeSegmentIndex(segments, time), [segments, time]);
  useLayoutEffect(() => onChange(index), [index, onChange]);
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
function useTranscript(trackId: number | undefined): { loading: boolean; segments: TranscriptSegment[] } {
  const [loaded, setLoaded] = useState(() => keptTranscript(trackId));
  const [failed, setFailed] = useState<number>();
  useEffect(() => {
    if (trackId === undefined) return;
    let left = false;
    loadTranscript(trackId)
      .then((transcript) => !left && setLoaded(transcript))
      // Unavailable (no transcript, not the owner, offline): nothing new to show.
      .catch((err) => {
        if (left) return;
        console.error('Failed to load transcript', err);
        setFailed(trackId);
      });
    return () => {
      left = true;
    };
  }, [trackId]);
  const transcript = loaded?.trackId === trackId ? loaded : keptTranscript(trackId);
  return { loading: !transcript && failed !== trackId, segments: transcript?.segments ?? NO_SEGMENTS };
}

/** One track's transcript (remounted per track, so search and following reset). */
function TranscriptView({ trackId, segments }: { trackId: number; segments: TranscriptSegment[] }) {
  const { seek, play } = usePlayer();
  const [query, setQuery] = useState('');
  /** -1 before the first line; null until it is known. */
  const [line, setLine] = useState<number | null>(null);
  const activeIndex = line ?? -1;
  const contentRef = useRef<HTMLDivElement>(null);
  const position = useRef(0);
  const scrubbing = useScrubbing();
  const term = query.toLowerCase();
  // Dragging the seek bar to before the first line leads to that, too.
  const followed = line === null ? -1 : Math.max(0, line);
  const follow = useFollow(
    followed,
    (behavior) => scrollToLine(contentRef.current, followed, behavior),
    () => contentRef.current?.scrollTop ?? 0,
    scrubbing,
  );
  const { setFollowing } = follow;

  // Searching jumps to the first match (following stops in onSearch).
  useEffect(() => {
    if (!term) return;
    const first = segments.findIndex((s) => matchesTerm(s.text, term));
    if (first >= 0) scrollToLine(contentRef.current, first);
  }, [term, segments]);

  const jumpTo = useCallback(
    (segment: TranscriptSegment) => {
      offerAudioJumpBack({ trackId, position: position.current }, { trackId, position: segment.start });
      seek(segment.start);
      play();
      setFollowing(true);
    },
    [trackId, seek, play, setFollowing],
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

  return (
    <TranscriptBox
      query={query}
      onQuery={onSearch}
      status={term && !segments.some((s) => matchesTerm(s.text, term)) ? 'No results' : null}
      contentRef={contentRef}
      follow={follow}
      isCurrent={(el) => Number(el.dataset.index) === activeIndex}
    >
      <PositionKeeper at={position} />
      <ActiveLineWatcher segments={segments} onChange={setLine} />
      {lines}
    </TranscriptBox>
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

/** "Segment 5 of 61 · 3 hr 2 min left in book", or an episode's time left at the chosen speed. */
function TimeLeft() {
  const { currentTrack, playlist, queue, queueIndex, playbackRate } = usePlayer();
  const { position, duration } = usePlayerTime();
  const guest = useGuest();
  if (!currentTrack || !isSpoken(currentTrack.type) || duration <= 0) return null;
  let left = duration - position;
  let prefix = '';
  let suffix = ' left';
  if (currentTrack.type === 'audiobook' && (guest ? guest.hasChapters : playlist) && queue[queueIndex]?.id === currentTrack.id && queue.length > 1) {
    left += queue.slice(queueIndex + 1).reduce((total, t) => total + (t.duration || 0), 0);
    prefix = `Segment ${queueIndex + 1} of ${queue.length} · `;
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

/** Above the seek bar: friends who are in the same part of the audiobook. */
function FriendsInTrack({ playlistId }: { playlistId: number }) {
  const { currentTrack, seek } = usePlayer();
  const { position, duration } = usePlayerTime();
  const friends = useFriendPlaces(playlistId);
  if (!currentTrack || duration <= 0) return null;
  const trackId = currentTrack.id;
  const here = friends.filter((p) => p.track_id === trackId);
  if (!here.length) return null;
  return (
    <div className="focus-friends">
      <FriendMarkers
        places={here}
        fractionOf={(p) => p.position / duration}
        aheadOf={(p) => p.position - position}
        onJump={(p) => {
          offerAudioJumpBack({ trackId, position }, { trackId, position: p.position });
          seek(p.position);
        }}
      />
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

/** The e-reader crashed: it would again the next time the player is opened. */
function ReaderFailed() {
  const toast = useToast();
  useEffect(() => {
    toast("Couldn't open the book", 'error');
    setReaderPrefs({ view: 'player' });
  }, [toast]);
  return null;
}

function Player({ close }: { close: () => void }) {
  const { currentTrack: track, playlist, queue, upNext } = usePlayer();
  const { openBookmarks, openDevices } = useAppModals();
  const hasOtherDevices = useHasOtherDevices();
  const guest = useGuest();
  const panelRef = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<Tab | null>(null);
  const { loading: transcriptLoading, segments } = useTranscript(track?.id);
  const artwork = cleanIconUrl(track?.icon_url);
  const tint = useCoverTint(artwork);

  const isBook = guest ? guest.hasChapters : track?.type === 'audiobook' && !!playlist;
  const { loading, book, reload } = useBook(playlist?.id, track?.id);
  const inBook = !!book?.content && book.sync.tracks.some((t) => t.track_id === track?.id);
  // The book replaces the transcript, so nothing is shown before it is known which.
  const hasTranscript = !loading && (inBook || segments.length > 0);
  const isWaiting = !hasTranscript && !!track && !!book?.sync.waiting.includes(track.id);
  // There is going to be something, so its tab is there from the start.
  const isLoading = !hasTranscript && !isWaiting && (loading || transcriptLoading) && track?.transcript_status === 'completed';
  const hasText = hasTranscript || isWaiting || isLoading;
  // In a shared session it is the host's, and may be all that is known of their playlist.
  const hasQueue = guest ? isBook || queue.length > 1 || upNext.length > 0 : !!playlist || upNext.length > 0;
  const hasPanel = !!track && (hasText || hasQueue);
  const isTextOnly = !!guest && !hasQueue;
  const tab: Tab = isTextOnly || ((picked === 'transcript' ? hasText : hasTranscript || isLoading) && picked !== 'queue') ? 'transcript' : 'queue';
  const queueLabel = isBook ? 'Segments' : 'Up next';

  const content = book?.content;
  const reading = useReaderPrefs().view === 'reader' && !!track && !!content;
  const wasReading = useRef(false);
  useEffect(() => {
    // The button that was pressed went with the view it was in. (A player that
    // opens gets the focus from PageAnnouncer.)
    const main = document.querySelector<HTMLElement>('.focus-sheet main');
    if (reading !== wasReading.current && !main?.contains(document.activeElement)) main?.focus({ preventScroll: true });
    wasReading.current = reading;
    // Its pages are gone, and so is the way back to one.
    if (reading) return () => endJumpBack('page');
  }, [reading]);

  if (reading) {
    return (
      <ErrorBoundary fallback={() => <ReaderFailed />}>
        <ReaderView key={content.id} content={content} sync={book.sync} onClose={close} onLeave={() => setReaderPrefs({ view: 'player' })} onGone={reload} />
      </ErrorBoundary>
    );
  }

  return (
    <>
      <SessionStrip />
      <main className="focus" style={tint} tabIndex={-1}>
        <div className="focus-top">
          <button type="button" id="close-player-btn" className="icon-btn" title="Close" aria-label="Close the full-screen player" onClick={close}>
            <i className="fas fa-chevron-down" aria-hidden="true"></i>
          </button>
          <div className="focus-from">
            {playlist ? (
              <Link className="plain-link" to={`/playlists/${playlist.id}/`} title="Go to playlist">
                {playlist.name}
              </Link>
            ) : (
              guest?.book
            )}
          </div>
          {track && content && (
            <button type="button" className="icon-btn" title="Read the book" aria-label="Read the book" onClick={() => setReaderPrefs({ view: 'reader' })}>
              <i className="fas fa-book-open" aria-hidden="true"></i>
            </button>
          )}
        </div>

        {!track ? (
          <EmptyState
            isPage
            icon="fa-headphones"
            title={guest ? `${guest.host.username} isn't playing anything` : 'No track selected'}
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
                {!guest && <RemoteDeviceNote />}
              </div>
              <div>
                {isBook && playlist && !guest && <FriendsInTrack playlistId={playlist.id} />}
                <SeekBar />
              </div>
              <Transport />
              <div className="focus-tools">
                {(!guest || guest.canControl) && (
                  <label className="focus-tool">
                    <SpeedSelect />
                    Speed
                  </label>
                )}
                <SleepTool />
                {!guest && hasOtherDevices && (
                  <button type="button" className="focus-tool" onClick={openDevices}>
                    <i className="fas fa-computer" aria-hidden="true"></i>
                    Devices
                  </button>
                )}
                {!guest && (
                  <button type="button" className="focus-tool" onClick={openBookmarks}>
                    <i className="fas fa-bookmark" aria-hidden="true"></i>
                    Bookmark
                  </button>
                )}
                {hasPanel && !isTextOnly && (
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
                  {hasText && (
                    <PanelTab tab="transcript" selected={tab === 'transcript'} onSelect={setPicked}>
                      Transcript
                    </PanelTab>
                  )}
                  {!isTextOnly && (
                    <PanelTab tab="queue" selected={tab === 'queue'} onSelect={setPicked}>
                      {queueLabel}
                    </PanelTab>
                  )}
                </div>
                {tab === 'transcript' && inBook ? (
                  <BookView key={`${track.id}-${book.content!.id}`} trackId={track.id} content={book.content!} sync={book.sync} />
                ) : tab === 'transcript' && hasTranscript ? (
                  <TranscriptView key={track.id} trackId={track.id} segments={segments} />
                ) : tab === 'transcript' ? (
                  <div className="focus-panel-body">
                    <p className="text-muted p-3 mb-0" role="status">
                      {isLoading ? 'Loading…' : 'The book shows up here once this track is transcribed.'}
                    </p>
                  </div>
                ) : (
                  <div className="focus-panel-body">
                    {/* A guest's rows have nothing to focus, to scroll it with the keyboard. */}
                    <div className="overflow-auto px-2 pt-2" tabIndex={guest ? 0 : undefined}>
                      {isBook ? <QueueList key={playlist?.id ?? guest?.book} chapters /> : <QueueList key="queue" />}
                    </div>
                  </div>
                )}
              </section>
            )}
          </div>
        )}
      </main>
    </>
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
      <JumpBackButton />
      <PageErrorBoundary resetKey="">
        <Player close={close} />
      </PageErrorBoundary>
    </div>
  );
}
