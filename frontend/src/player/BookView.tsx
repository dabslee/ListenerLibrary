// The transcript box when the playlist has a book: the pages the track reads
// from, as the book has them, with the sentence being read highlighted.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { EbookContent, EbookCue, EbookSync } from '../api/types';
import { scrollBehavior } from '../lib/focus';
import { useFollow } from '../lib/useFollow';
import { addFonts, drawPage, fitPages, type SentenceElements } from './bookPage';
import { useGuest } from '../sessions/context';
import { usePlayer } from './context';
import { offerAudioJumpBack, PositionKeeper } from './jumpBack';
import { pagesOf, sentenceAt, sentencePlaces } from './readalong';
import { useScrubbing, useTextTime } from './scrub';
import TranscriptBox from './TranscriptBox';
import { matchesTerm } from './transcript';

/** Follows playback and the seek bar, and reports the sentence only when it changes. */
function SentenceWatcher({ cues, onChange }: { cues: readonly EbookCue[]; onChange: (sentence: number) => void }) {
  const { time } = useTextTime();
  const sentence = useMemo(() => sentenceAt(cues, time), [cues, time]);
  useLayoutEffect(() => onChange(sentence), [sentence, onChange]);
  return null;
}

/** Center a sentence in `container`; one that is taller starts at its top. */
function scrollToSentence(container: HTMLElement | null, elements: HTMLElement[] | undefined, behavior: ScrollBehavior = scrollBehavior()) {
  if (!container || !elements) return;
  const { top } = elements[0].getBoundingClientRect();
  const { bottom } = elements[elements.length - 1].getBoundingClientRect();
  const height = bottom - top;
  const room = Math.max(0, container.clientHeight - height) / 2;
  container.scrollTo({ top: container.scrollTop + top - container.getBoundingClientRect().top - room, behavior });
}

/** For comparing what is typed with what is printed. */
const plain = (text: string) => text.replace(/\u00ad/g, '').replace(/[\u2018\u2019\u02bc]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, ' ');

/** One track's pages (remounted per track, so search and following reset). */
export default function BookView({ trackId, content, sync }: { trackId: number; content: EbookContent; sync: EbookSync }) {
  const { currentTrack, playlist, queue, seek, play, playPlaylist } = usePlayer();
  const cues = useMemo(() => sync.tracks.find((t) => t.track_id === trackId)?.cues ?? [], [sync, trackId]);
  const inPlaylist = !!playlist;
  const isGuest = useGuest() !== null;
  const places = useMemo(() => sentencePlaces(sync), [sync]);
  const contentRef = useRef<HTMLDivElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  /** The sentences on the pages drawn. */
  const [sentences, setSentences] = useState<SentenceElements>(new Map());
  const [active, setActive] = useState(-1);
  const position = useRef(0);
  const scrubbing = useScrubbing();
  const follow = useFollow(
    // Not before there is something to scroll to.
    sentences.has(active) ? active : -1,
    (behavior) => scrollToSentence(contentRef.current, sentences.get(active), behavior),
    () => contentRef.current?.scrollTop ?? 0,
    scrubbing,
  );
  const { setFollowing, catchUp } = follow;

  useEffect(() => addFonts(content), [content]);

  const pages = useMemo(() => pagesOf(content.documents, cues), [content, cues]);
  // A new list each time the times are asked for, of the same pages.
  const drawn = pages.length ? `${content.id}:${pages[0].first}:${pages.length}` : '';
  useLayoutEffect(() => {
    const found: SentenceElements = new Map();
    pagesRef.current?.replaceChildren(
      ...pages.map((page) => {
        // The outer element keeps the page in its place: a page's own styles
        // could undo that on the element that has the shadow root.
        const box = document.createElement('div');
        box.className = 'book-page';
        const host = document.createElement('div');
        box.append(host);
        drawPage(host, page, content, found);
        // Links lead elsewhere in the book, which is for the e-reader: here they are text.
        for (const link of host.shadowRoot?.querySelectorAll('a[data-to]') ?? []) {
          link.removeAttribute('data-to');
          link.removeAttribute('data-note');
        }
        return box;
      }),
    );
    setSentences(found);
  }, [drawn]);

  // Pictures and fonts that arrive, or a turned phone, move the text.
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined' || !pagesRef.current) return;
    const observer = new ResizeObserver(() => {
      if (pagesRef.current) fitPages(pagesRef.current.children);
      catchUp('auto');
    });
    observer.observe(pagesRef.current);
    return () => observer.disconnect();
  }, [catchUp]);

  useLayoutEffect(() => {
    const elements = sentences.get(active) ?? [];
    for (const el of elements) el.dataset.now = '';
    elements[0]?.setAttribute('aria-current', 'true');
    return () => {
      for (const el of elements) delete el.dataset.now;
      elements[0]?.removeAttribute('aria-current');
    };
  }, [sentences, active]);

  useEffect(() => {
    for (const [number, elements] of sentences) {
      const place = places.get(number);
      // One of another track needs the playlist to go on in.
      const playable = !isGuest && !!place && (place.trackId === trackId || cues.some((cue) => cue[0] === number) || inPlaylist);
      for (const el of elements) el.toggleAttribute('data-play', playable);
      if (playable) {
        elements[0].tabIndex = 0;
        elements[0].setAttribute('aria-description', 'Press Enter to play from here');
      } else {
        // The same page, now in a shared session.
        elements[0]?.removeAttribute('tabindex');
        elements[0]?.removeAttribute('aria-description');
      }
    }
  }, [sentences, places, cues, trackId, inPlaylist, isGuest]);

  const playFrom = useCallback(
    (el: EventTarget | undefined) => {
      const number = (el as HTMLElement | undefined)?.closest?.<HTMLElement>('[data-s]')?.dataset.s;
      if (number === undefined) return;
      const sentence = Number(number);
      const start = cues.find((cue) => cue[0] === sentence)?.[1];
      const from = { trackId, position: position.current };
      if (start !== undefined) {
        offerAudioJumpBack(from, { trackId, position: start });
        seek(start);
        play();
      } else {
        // A page may go on in the next track, or begin in the one before.
        const place = places.get(sentence);
        const index = place ? queue.findIndex((t) => t.id === place.trackId) : -1;
        if (!place || index < 0 || !playlist || currentTrack?.id === place.trackId) return;
        offerAudioJumpBack(from, { trackId: place.trackId, position: place.start });
        playPlaylist(playlist, queue, index, { position: place.start, exactPosition: true });
      }
      setFollowing(true);
    },
    [cues, places, trackId, seek, play, playPlaylist, playlist, queue, currentTrack, setFollowing],
  );

  // --- Search: the text stays whole, and Enter goes from match to match ---
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const term = plain(query).trim().toLowerCase();
  const matches = useMemo(() => {
    if (!term) return [];
    const text = (elements: HTMLElement[]) => plain(elements.map((el) => el.textContent).join(''));
    return [...sentences.values()].filter((elements) => matchesTerm(text(elements), term));
  }, [sentences, term]);
  useEffect(() => {
    for (const el of matches.flat()) el.dataset.match = '';
    return () => {
      for (const el of matches.flat()) delete el.dataset.match;
    };
  }, [matches]);
  useEffect(() => {
    if (!matches.length) return;
    setFollowing(false);
    scrollToSentence(contentRef.current, matches[at % matches.length]);
  }, [matches, at, setFollowing]);

  return (
    <TranscriptBox
      query={query}
      onQuery={(value) => {
        setQuery(value);
        setAt(0);
      }}
      onNext={() => setAt((n) => n + 1)}
      status={!term ? null : matches.length ? `${(at % matches.length) + 1} of ${matches.length}` : 'No results'}
      contentRef={contentRef}
      follow={follow}
      isCurrent={(el) => el.dataset.s === String(active)}
    >
      <PositionKeeper at={position} />
      <SentenceWatcher cues={cues} onChange={setActive} />
      <div
        ref={pagesRef}
        onClick={(e) => playFrom(e.nativeEvent.composedPath()[0])}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          playFrom(e.nativeEvent.composedPath()[0]);
        }}
      />
    </TranscriptBox>
  );
}
