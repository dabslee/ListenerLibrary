// The e-reader: the whole book, page by page, going along with the audio.
// ReaderPage.tsx draws the pages; this decides which one, and what is next to it.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { EbookAnnotation, EbookContent, EbookCue, EbookPoint, EbookSync } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { useToast } from '../components/Toasts';
import { formatLong } from '../lib/format';
import { useLook } from '../lib/look';
import { useMediaQuery } from '../lib/useMediaQuery';
import { usePlayer, usePlayerTime } from '../player/context';
import { useGuest } from '../sessions/context';
import { getJumpBack, offerAudioJumpBack, offerJumpBack, type JumpBackPoint } from '../player/jumpBack';
import { bookClock, cueAt, secondsBetween, sentencePlaces } from '../player/readalong';
import {
  bookText, chapterAt, chaptersOf, documentOf, fractionOf, locationCount, locationOf, placeOf, sentenceAtFraction, shorten, type BookText,
} from './bookText';
import { useAudioMarks, type ReaderMark } from './audioMarks';
import { inBookOrder, useBookNotes } from './notes';
import { forgetOpenAt, openAt } from './openAt';
import type { Paint } from './pageDocument';
import { ScrolledSurface } from './pageScrolled';
import type { Cause, PageView, Surface, Target } from './pageTypes';
import ReaderPage, { type PageHandlers, type Tap } from './ReaderPage';
import { deleteQuestion } from './NotebookPanel';
import { ContentsPanel, FootnotePanel, LookupPanel, NotebookPanel, SearchPanel, SelectionMenu, SettingsPanel } from './panels';
import { FOOTERS, setReaderPrefs, useReaderPrefs } from './prefs';
import { AudioButtons, BookmarkRibbon, BookSlider, ReaderControls, ReaderFooter, ReaderHeader, type PanelName } from './ReaderChrome';
import { noteHtml, seemsNote } from './ReaderLinks';
import { clearSelection, selectedRange, unionRect } from './selection';
import type { GoTo, TextSelection } from './types';
import { useClearLine } from './useClearLine';
import { useIdleHide } from './useIdleHide';

const FLASH_MS = 2000;
/** How long to wait for where the reader was, with nothing on the page. */
const PATIENCE_MS = 1200;
/** Reading the text of a book this long (characters of HTML) would hold up opening it. */
const LONG_BOOK = 1_500_000;
const BOOKMARK_CHARS = 120;
const LINE_PX = 60;
const NO_CUES: EbookCue[] = [];
const TYPES_IN = 'input, select, textarea, [contenteditable]:not([contenteditable=false]), [role=slider], [role=tab], [role=option], [role=menuitem]';

type Panel = { name: PanelName; query?: string } | { name: 'lookup'; text: string } | { name: 'note'; html: string; target: Target };

interface AudioTime {
  position: number;
  duration: number;
}

interface AudioPlace {
  trackId: number;
  position: number;
}

/** The slider being dragged. */
interface Drag {
  /** Where to. */
  sentence: number;
  /** Where it began: the page, whether that went along with the audio, and the audio. */
  from: PageView;
  following: boolean;
  /** The sentence that was read there. */
  read: number;
  trackId: number | undefined;
  position: number;
}

/** Renders for every step of the audio, so that the e-reader doesn't. */
function AudioWatcher({ onTime }: { onTime: (now: AudioTime) => void }) {
  const { position, duration } = usePlayerTime();
  useLayoutEffect(() => onTime({ position, duration }), [position, duration, onTime]);
  return null;
}

/** Its sentences and where they are; null until that is known, which takes a moment for a long book. */
function useBookText(content: EbookContent): BookText | null {
  const isLong = useMemo(() => content.documents.reduce((total, d) => total + d.html.length, 0) > LONG_BOOK, [content]);
  const [text, setText] = useState(() => (isLong ? null : bookText(content)));
  useEffect(() => {
    if (!isLong) return setText(bookText(content));
    const timer = setTimeout(() => setText(bookText(content)), 300);
    return () => clearTimeout(timer);
  }, [content, isLong]);
  return text;
}

/** Where someone is who has read `share` (0 to 1) of a sentence. */
const pointIn = (page: Surface, sentence: number, share: number): EbookPoint => [
  sentence, Math.floor(share * (page.drawn().find((d) => d.sentences.has(sentence))?.length(sentence) ?? 0)),
];

const isPlaceSame = (a: PageView | null, b: PageView | null) =>
  !!a && !!b && a.place.document === b.place.document && a.place.sentence === b.place.sentence && a.offset === b.offset && a.page === b.page;

/** Opened anew when a shared session begins or ends: from then on another player leads, and the pages of the one before say nothing. */
export default function ReaderView(props: Parameters<typeof Reader>[0]) {
  return <Reader key={useGuest()?.sessionId ?? 'own'} {...props} />;
}

function Reader({ content, sync, onClose, onLeave, onGone }: {
  content: EbookContent;
  sync: EbookSync;
  /** Close the full-screen player. */
  onClose: () => void;
  /** Back to the player view. */
  onLeave: () => void;
  /** The server has another book now, or none. */
  onGone: () => void;
}) {
  const { user } = useAuth();
  const { currentTrack, playlist, queue, isPlaying, playbackRate, seek, play, jumpTo } = usePlayer();
  const prefs = useReaderPrefs();
  const { button } = useLook();
  const notes = useBookNotes(content.id, user?.id ?? 0, content, playlist?.id);
  const toast = useToast();
  const isPhone = useMediaQuery('(max-width: 767.98px)');
  const trackId = currentTrack?.id;

  const mainRef = useRef<HTMLElement>(null);
  const panelsRef = useRef<HTMLDivElement>(null);
  const surface = useRef<Surface | null>(null);

  const cues = useMemo(() => sync.tracks.find((t) => t.track_id === trackId)?.cues ?? NO_CUES, [sync, trackId]);
  const starts = useMemo(() => new Map(cues), [cues]);
  const places = useMemo(() => sentencePlaces(sync), [sync]);

  const [view, setView] = useState<PageView | null>(null);
  /** The sentence being read, or that the slider is dragged to; or -1. */
  const [now, setNow] = useState(-1);
  const [isDragging, setIsDragging] = useState(false);
  /** The sentence the slider was last dragged to, which the controls shouldn't hide; -1 once they are gone. */
  const [landed, setLanded] = useState(-1);
  /** A place that was picked to open the book at. */
  const [asked] = useState(() => openAt(content.id));
  useEffect(forgetOpenAt, []);
  const [following, setFollowing] = useState(!asked);
  const [controls, setControls] = useState(true);
  /** Asked for with a screen reader's button: they stay until they are hidden with it. */
  const [isPinned, setIsPinned] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [menu, setMenu] = useState<{ selection: TextSelection; annotation: EbookAnnotation | null } | null>(null);
  const [flash, setFlash] = useState(-1);
  const [said, setSaid] = useState('');
  /** Nothing is shown until it is known where the reader was. */
  const [placed, setPlaced] = useState(false);

  const audio = useRef<AudioTime>({ position: 0, duration: 0 });
  const drag = useRef<Drag | null>(null);
  /** Read by what runs outside a render. */
  const latest = useRef({ cues, now, following, isHeld: false, controls, panel, menu });
  useLayoutEffect(() => {
    // The settings are not about the page: it goes on as they change.
    latest.current = { cues, now, following, isHeld: !!menu || (!!panel && panel.name !== 'settings'), controls, panel, menu };
  });

  // --- Going along with the audio ---

  /** The sentence at the time of the audio (or that the slider is dragged to), and how much of it has been read. */
  const audioNow = useCallback((): { sentence: number; share: number } | null => {
    if (drag.current) return { sentence: drag.current.sentence, share: 0 };
    const list = latest.current.cues;
    const { position, duration } = audio.current;
    const at = cueAt(list, position);
    if (at < 0) return null;
    const [sentence, start] = list[at];
    const end = list[at + 1]?.[1] ?? duration;
    return { sentence, share: end > start ? Math.min(Math.max((position - start) / (end - start), 0), 0.999) : 0 };
  }, []);

  const follow = useCallback((isHurried = false) => {
    const { following: isFollowing, isHeld } = latest.current;
    const at = audioNow();
    const page = surface.current;
    if (!page || !at) return;
    if (!drag.current && (!isFollowing || isHeld || selectedRange(page.drawn().map((d) => d.root)))) return;
    page.follow(at.sentence, at.share, isHurried || !!drag.current);
  }, [audioNow]);

  const frame = useRef(0);
  const catchUp = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      setNow(audioNow()?.sentence ?? -1);
      follow();
      if (drag.current) setLanded(drag.current.sentence);
    });
  }, [audioNow, follow]);
  const onTime = useCallback((time: AudioTime) => {
    audio.current = time;
    catchUp();
  }, [catchUp]);
  useEffect(() => () => {
    cancelAnimationFrame(frame.current);
    // Or nothing would be asked for again, should the effects run twice.
    frame.current = 0;
  }, []);

  // The next track, or one that was lined up meanwhile; once nothing holds the page anymore;
  // and in the other layout, which starts with what was at the top of the screen.
  const isHeld = !!menu || (!!panel && panel.name !== 'settings');
  useEffect(() => {
    setNow(audioNow()?.sentence ?? -1);
    if (!isHeld) follow();
  }, [cues, isHeld, following, prefs.flow, audioNow, follow]);

  const guest = useGuest();
  const isGuest = guest !== null;
  const canPlay = useCallback((sentence: number): boolean => {
    // The host of a shared session moves the audio.
    if (isGuest) return false;
    if (starts.has(sentence)) return true;
    const place = places.get(sentence);
    return !!place && !!playlist && place.trackId !== trackId && queue.some((t) => t.id === place.trackId);
  }, [isGuest, starts, places, playlist, queue, trackId]);

  /** The page doesn't move while something in it is selected. */
  const deselect = useCallback(() => {
    setMenu(null);
    const roots = surface.current?.drawn().map((d) => d.root) ?? [];
    if (selectedRange(roots)) clearSelection(roots);
  }, []);

  /** What is paused stays so, unless it is to start. */
  const moveAudio = useCallback((to: AudioPlace, isStarting = false) => {
    if (to.trackId === trackId) {
      seek(to.position);
      if (isStarting) play();
      return;
    }
    const index = queue.findIndex((t) => t.id === to.trackId);
    if (index >= 0) jumpTo(index, 'queue', { position: to.position, exactPosition: true, autoplay: isStarting || isPlaying });
  }, [trackId, queue, isPlaying, seek, play, jumpTo]);

  /** Take the audio to a sentence it has (canPlay), with a way back to `from` if that is given. */
  const bringAudio = useCallback((sentence: number, from: AudioPlace | null, isStarting = false) => {
    const start = trackId === undefined ? undefined : starts.get(sentence);
    const place = places.get(sentence);
    const to = start !== undefined ? { trackId: trackId!, position: start } : { trackId: place!.trackId, position: place!.start };
    if (from) offerAudioJumpBack(from, to);
    moveAudio(to, isStarting);
    latest.current.following = true;
    setFollowing(true);
  }, [trackId, starts, places, moveAudio]);
  /** For a way back, which is used later on. */
  const latestMove = useRef(moveAudio);
  useLayoutEffect(() => {
    latestMove.current = moveAudio;
  });

  const playFrom = useCallback((sentence: number) => {
    if (trackId === undefined || !canPlay(sentence)) return;
    deselect();
    bringAudio(sentence, { trackId, position: audio.current.position }, true);
  }, [trackId, canPlay, deselect, bringAudio]);

  // --- Where the book opens ---

  /** The reader has been somewhere already: what comes in late doesn't lead away from there. */
  const moved = useRef(!!asked);
  const startAt = useCallback((): Target => {
    if (asked) return { ...placeOf(content, asked[0]), offset: asked[1], exact: true };
    const { opened } = notes;
    const saved = opened && opened.document < content.documents.length ? { document: opened.document, sentence: opened.sentence } : null;
    const at = audioNow();
    if (!isPlaying && saved && !opened!.following) return saved;
    if (at) return { document: documentOf(content.documents, at.sentence), sentence: at.sentence, exact: true };
    return saved ?? { document: 0 };
  }, [asked, notes, content, audioNow, isPlaying]);
  /** What is playing has a place in the book, so it says where to open it. */
  const isLed = isPlaying && now >= 0;
  const isKnown = notes.opened !== undefined || isLed || !!asked;
  useEffect(() => {
    if (placed) return;
    const open = () => {
      if (moved.current) return setPlaced(true);
      surface.current?.go(startAt(), 'jump');
      const { opened } = notes;
      setFollowing(isPlaying || !opened || opened.following);
      setPlaced(true);
    };
    if (isKnown) return open();
    const timer = setTimeout(open, PATIENCE_MS);
    return () => clearTimeout(timer);
  }, [isKnown]);
  // It took longer than that.
  const wasKnown = useRef(isKnown);
  useEffect(() => {
    if (!isKnown || wasKnown.current || !placed) return;
    wasKnown.current = true;
    const { opened } = notes;
    if (moved.current || !opened) return;
    const follows = isPlaying || opened.following;
    if (follows && audioNow()) return;
    surface.current?.go(startAt(), 'jump');
    setFollowing(follows);
  }, [isKnown, placed]);

  useClearLine(mainRef, surface, landed, !!menu);

  const { setReading, elsewhere, gone, problem } = notes;
  const isAudioHere = now >= 0;
  const document_ = view?.place.document;
  const sentence_ = view?.place.sentence;
  useEffect(() => {
    // Pages that a friend's shared session leads through aren't where the user is in the book.
    if (isGuest) return;
    if (!placed || !isKnown || isDragging || document_ === undefined || sentence_ === undefined) return;
    // Only opening the book isn't reading on: the page can begin well before
    // the place, and each device would take it back a little further.
    if (!moved.current && !(following && isAudioHere)) return;
    setReading({ document: document_, sentence: sentence_, following });
  }, [isGuest, placed, isKnown, isDragging, document_, sentence_, following, isAudioHere, setReading]);

  // --- What the page says ---

  const text = useBookText(content);
  const chapters = useMemo(() => (text || content.contents?.length ? chaptersOf(content) : []), [content, text]);
  const chapterIndex = view ? chapterAt(chapters, view.place) : -1;
  const chapter = chapters[chapterIndex]?.title ?? '';
  const title = content.title || playlist?.name || currentTrack?.name || 'Book';
  const fraction = text && view ? (view.atEnd ? 1 : fractionOf(text, view.place.sentence)) : 0;
  const percent = text && view ? (view.atEnd ? 100 : Math.min(99, Math.floor(fraction * 100))) : null;
  const inBook = guest ? guest.hasChapters : !!playlist;
  const clock = useMemo(() => bookClock(sync, inBook ? queue : currentTrack ? [currentTrack] : []), [sync, inBook, queue, currentTrack]);

  /** The page can begin well before the sentence being read, even in the chapter before. */
  const isReadHere = !!view && (following || isDragging) && now >= view.first && now <= view.last;
  const readUpTo = isReadHere ? now : (view?.place.sentence ?? 0);
  const latestRead = useRef(readUpTo);
  useLayoutEffect(() => {
    latestRead.current = readUpTo;
  });
  const timeLeft = (to: number, from = readUpTo): string =>
    text && view ? formatLong(secondsBetween(clock, text.before, from, to, playbackRate)) : '';
  const info = (): string => {
    if (!view) return '';
    switch (prefs.footer) {
      case 'page':
        return `Page ${view.page + 1} of ${view.pages}`;
      case 'chapter-time': {
        const next = chapters.reduce((least, c) => (c.sentence > readUpTo ? Math.min(least, c.sentence) : least), text?.sentences.length ?? 0);
        return text ? `${timeLeft(next)} left in chapter` : '';
      }
      case 'book-time':
        return text ? `${timeLeft(text.sentences.length)} left in book` : '';
      case 'location':
        return text ? `Location ${locationOf(text, view.place.sentence)} of ${locationCount(text)}` : '';
    }
    return '';
  };
  const nextInfo = () => {
    const at = FOOTERS.findIndex((f) => f.value === prefs.footer);
    setReaderPrefs({ footer: FOOTERS[(at + 1) % FOOTERS.length].value });
  };

  // --- Panels ---

  const opener = useRef<HTMLElement | null>(null);
  const openPanel = useCallback((next: Panel) => {
    if (!latest.current.panel) opener.current = document.activeElement as HTMLElement | null;
    // Or the menu for what is selected would come back over it.
    deselect();
    setPanel(next);
  }, [deselect]);
  /** The focus goes back to what opened it, or to the page when that is gone. */
  const refocus = useCallback(() => {
    requestAnimationFrame(() => {
      const { activeElement } = document;
      if (activeElement && activeElement !== document.body) return;
      const to = opener.current;
      const canHaveIt = to?.isConnected && to !== document.body && (to.checkVisibility?.({ visibilityProperty: true }) ?? true);
      (canHaveIt ? to : mainRef.current)?.focus({ preventScroll: true });
      opener.current = null;
    });
  }, []);
  const closePanel = useCallback(() => {
    setPanel(null);
    refocus();
  }, [refocus]);
  const closeMenu = useCallback(() => {
    deselect();
    refocus();
  }, [deselect, refocus]);

  const hideControls = useCallback(() => {
    // What is hidden can't keep the focus.
    const { activeElement } = document;
    if (activeElement?.closest('.reader-header, .reader-controls')) mainRef.current?.focus({ preventScroll: true });
    setControls(false);
    setIsPinned(false);
    setLanded(-1);
  }, []);
  useIdleHide(mainRef, controls && placed && isPlaying && !isPinned && !isDragging && !menu && !panel, hideControls);

  const toggleByButton = () => {
    if (controls) return hideControls();
    setControls(true);
    setIsPinned(true);
  };

  // --- Going places ---

  const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(flashTimer.current), []);
  const point = useCallback((sentence: number) => {
    clearTimeout(flashTimer.current);
    setFlash(sentence);
    flashTimer.current = setTimeout(() => setFlash(-1), FLASH_MS);
  }, []);
  useEffect(() => {
    if (asked) point(asked[0]);
  }, [asked, point]);

  /** What a way back to a page is called; `sentence` is the one that was read there, as the slider counts. */
  const labelOf = useCallback((from: PageView, sentence: number) => {
    if (!text) return `page ${from.page + 1}`;
    return from.atEnd && sentence === from.place.sentence ? '100%' : `${Math.floor(fractionOf(text, sentence) * 100)}%`;
  }, [text]);
  const offerPageBack = useCallback((from: PageView, wasFollowing: boolean, sentence: number) => {
    if (isPlaceSame(from, surface.current?.view() ?? null)) return;
    offerJumpBack({
      kind: 'page',
      label: labelOf(from, sentence),
      go: () => {
        surface.current?.go({ ...from.place, offset: from.offset }, 'jump');
        setFollowing(wasFollowing);
      },
    });
  }, [labelOf]);

  // Opened at a bookmark: the way back is to where the book would have opened.
  const wasOffered = useRef(!asked);
  const { opened } = notes;
  useEffect(() => {
    if (wasOffered.current || !placed || !text || opened === undefined) return;
    wasOffered.current = true;
    if (!opened || opened.document >= content.documents.length || surface.current?.isShown(opened.sentence)) return;
    offerJumpBack({
      kind: 'page',
      label: `${Math.floor(fractionOf(text, opened.sentence) * 100)}%`,
      go: () => {
        surface.current?.go({ document: opened.document, sentence: opened.sentence }, 'jump');
        setFollowing(opened.following);
      },
    });
  }, [placed, text, opened, content]);

  /** Go somewhere else in the book, offering the way back unless it is on this page. */
  const jump = useCallback((target: Target) => {
    const page = surface.current;
    const from = page?.view();
    if (!page || !from) return;
    const wasFollowing = latest.current.following;
    const read = latestRead.current;
    deselect();
    page.go(target, 'jump');
    moved.current = true;
    if (isPlaceSame(from, page.view())) return;
    latest.current.following = false;
    setFollowing(false);
    offerPageBack(from, wasFollowing, read);
  }, [offerPageBack, deselect]);

  const dragTo = (sentence: number) => {
    const from = surface.current?.view();
    if (!drag.current && !from) return;
    if (!drag.current) deselect();
    drag.current = { from: from!, following: latest.current.following, read: latestRead.current, trackId, position: audio.current.position, ...drag.current, sentence };
    setIsDragging(true);
    catchUp();
  };
  const endDrag = (): Drag | null => {
    const dragged = drag.current;
    // It can be let go before the page went along.
    if (dragged) follow();
    drag.current = null;
    setIsDragging(false);
    return dragged;
  };
  const cancelDrag = () => {
    const dragged = endDrag();
    if (dragged) surface.current?.go({ ...dragged.from.place, offset: dragged.from.offset }, 'jump');
    setLanded(-1);
    catchUp();
  };
  /** The way back of someone who read elsewhere than the audio was: to both. */
  const bothBack = useRef<JumpBackPoint | null>(null);
  const offerBothBack = ({ from, read, position }: Drag, audioTrack: number) => {
    bothBack.current = {
      kind: 'page',
      label: labelOf(from, read),
      go: () => {
        latest.current.following = false;
        setFollowing(false);
        surface.current?.go({ ...from.place, offset: from.offset }, 'jump');
        latestMove.current({ trackId: audioTrack, position });
      },
    };
    offerJumpBack(bothBack.current);
  };

  /** The audio goes where the slider is let go, or as near to it as there is any on the page. Without any, only the page does. */
  const dropAt = (sentence: number) => {
    dragTo(sentence);
    const dragged = endDrag();
    const seen = surface.current?.view();
    if (!dragged || !seen) return;
    moved.current = true;
    let to = sentence;
    while (to <= seen.last && !canPlay(to)) to++;
    if (to > seen.last) for (to = sentence; to >= seen.first && !canPlay(to); ) to--;
    // One that goes on from the page before would lead back to that.
    const isHere = to === sentence || (to >= seen.first && to <= seen.last && !!surface.current?.isPointShown([to, 0]));
    if (dragged.trackId !== undefined && canPlay(to) && isHere) {
      const offered = getJumpBack()?.point;
      const isAgain = !!offered && offered === bothBack.current;
      const isBoth = isAgain || (!dragged.following && !isPlaceSame(dragged.from, seen));
      bringAudio(to, isBoth ? null : { trackId: dragged.trackId, position: dragged.position });
      if (isAgain) offerJumpBack(offered);
      else if (isBoth) offerBothBack(dragged, dragged.trackId);
      setNow(to);
      setLanded(to);
    } else {
      setLanded(sentence);
      offerPageBack(dragged.from, dragged.following, dragged.read);
      latest.current.following = false;
      setFollowing(false);
      catchUp();
    }
  };

  // They have read on on another device, and come back to this one.
  const wentTo = useRef<typeof elsewhere>(null);
  useEffect(() => {
    if (!elsewhere || !placed || isHeld || wentTo.current === elsewhere) return;
    wentTo.current = elsewhere;
    if (isPlaying && latest.current.following && audioNow()) return;
    if (elsewhere.document >= content.documents.length) return;
    if (!surface.current?.isShown(elsewhere.sentence)) jump({ document: elsewhere.document, sentence: elsewhere.sentence });
    if (elsewhere.following && audioNow()) {
      latest.current.following = true;
      setFollowing(true);
    }
    // Not saved as a place of this device, as with opening the book.
    moved.current = false;
  }, [elsewhere, placed, isHeld]);

  useEffect(() => {
    if (gone) onGone();
  }, [gone]);
  useEffect(() => {
    if (problem) toast(problem.text, 'warning');
  }, [problem, toast]);

  const goTo = useCallback<GoTo>((place, options) => {
    const marked = options?.flash;
    if (marked !== undefined) {
      if (!surface.current?.isShown(marked)) jump({ document: place.document, sentence: marked, exact: true });
      point(marked);
    } else jump(place);
    if (isPhone) {
      closePanel();
      hideControls();
    }
  }, [jump, point, isPhone, closePanel, hideControls]);

  const openLink = ({ to, isNote, text: label }: Extract<Tap, { kind: 'link' }>) => {
    const [number, ...rest] = to.split('#');
    const target: Target = { document: Number(number), id: rest.join('#') };
    const page = content.documents[target.document];
    if (!page) return;
    const drawn = surface.current?.drawn().find((d) => d.index === target.document);
    const template = document.createElement('template');
    if (!drawn && target.id) template.innerHTML = page.html;
    const el = target.id ? (drawn ? drawn.find(target.id) : template.content.getElementById(target.id)) : null;
    const html = el && (isNote || seemsNote(el, label)) ? noteHtml(el) : '';
    if (html) openPanel({ name: 'note', html, target });
    else jump(target);
  };

  const turn = useCallback((step: 1 | -1) => {
    deselect();
    surface.current?.turn(step);
  }, [deselect]);

  // --- Fingers and keys ---

  const onTap = (tap: Tap) => {
    if (menu) return closeMenu();
    // They lie over the page.
    if (panel && (isPhone || panel.name === 'note' || panel.name === 'lookup')) return closePanel();
    if (tap.kind === 'link') return openLink(tap);
    if (tap.kind === 'mark') {
      const annotation = notes.annotations.find((a) => a.id === tap.id);
      const marks = surface.current?.drawn().flatMap((d) => [...d.root.querySelectorAll<HTMLElement>('x-h')].filter((el) => el.dataset.h === tap.id)) ?? [];
      const area = mainRef.current?.querySelector('.reader-area')?.getBoundingClientRect();
      const rect = area && unionRect(marks.flatMap((el) => [...el.getClientRects()]), area);
      if (annotation && rect) {
        opener.current = mainRef.current;
        setMenu({ annotation, selection: { start: annotation.start, end: annotation.end, text: annotation.text, rect } });
      }
      return;
    }
    if (prefs.tapToPlay && tap.sentence !== null && canPlay(tap.sentence)) return playFrom(tap.sentence);
    if (tap.zone === 'back') turn(-1);
    else if (tap.zone === 'forward') turn(1);
    else if (controls) hideControls();
    else setControls(true);
  };

  const describePage = (seen: PageView) => {
    const at = chapters[chapterAt(chapters, seen.place)]?.title;
    return `${at ? `${at}, page` : 'Page'} ${seen.page + 1} of ${seen.pages}`;
  };
  /** The sentence being read begins on this page, and the narrator is on the next one already. */
  const isBefore = (seen: PageView, at: { sentence: number; share: number }) => {
    if (seen.first === at.sentence || seen.last !== at.sentence) return false;
    const page = surface.current;
    return !page?.isPointShown(pointIn(page, at.sentence, at.share));
  };
  const onView = (seen: PageView, cause: Cause) => {
    setView((old) => (old && JSON.stringify(old) === JSON.stringify(seen) ? old : seen));
    if (cause !== 'layout') setMenu((old) => (old && cause !== 'hand' && !old.annotation ? old : null));
    if (cause !== 'hand') return;
    moved.current = true;
    const page = surface.current;
    const isPaged = !(page instanceof ScrolledSurface);
    // It stays selected on the page that was left (after the wheel, say).
    if (isPaged) deselect();
    const at = audioNow();
    const isHere = !!at && !!page?.isShown(at.sentence) && !(isPaged && isBefore(seen, at));
    // Turning back to the page being read goes along again. (Scrolling to it
    // doesn't: the text would be pulled out of the reader's hands.)
    if (isHere ? isPaged : latest.current.following) {
      latest.current.following = isHere;
      setFollowing(isHere);
    }
    // The slider turns pages too, with the arrow keys.
    if (latest.current.controls && !mainRef.current?.querySelector('.reader-controls :focus-visible')) hideControls();
    setSaid(describePage(seen));
  };
  const onSelect = (selection: TextSelection | null) => {
    if (selection) {
      if (panel) setPanel(null);
      opener.current = mainRef.current;
      setMenu({ selection, annotation: null });
    } else if (menu && !menu.annotation && !panelsRef.current?.contains(document.activeElement)) {
      // The keyboard of a phone was closed in the middle of a note.
      if (!panelsRef.current?.querySelector('.note-form')) setMenu(null);
    }
  };
  const handlers = useRef<PageHandlers>({ onView, onTap, onSelect });
  useLayoutEffect(() => {
    handlers.current = { onView, onTap, onSelect };
  });

  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    const target = e.composedPath()[0] as HTMLElement;
    const isElsewhere = !!target.closest?.('.modal, .offcanvas') || !!document.querySelector('.modal.show');
    const isInPanel = !!panelsRef.current?.contains(e.target as Node);
    if (isElsewhere) return;
    if (e.key.toLowerCase() === 'f' && !e.altKey && !e.shiftKey && (e.ctrlKey || e.metaKey || !(isInPanel || target.closest?.(TYPES_IN)))) {
      e.preventDefault();
      if (panel?.name !== 'search') openPanel({ name: 'search' });
      return;
    }
    if (isInPanel || target.closest?.(TYPES_IN) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.shiftKey && /^(Arrow|Home$|End$)/.test(e.key)) {
      // They change what is selected; the player would skip.
      e.stopPropagation();
      return;
    }
    const page = surface.current;
    const isScrolled = page instanceof ScrolledSurface;
    const act = {
      ArrowLeft: () => turn(-1),
      PageUp: () => turn(-1),
      ArrowRight: () => turn(1),
      PageDown: () => turn(1),
      Home: () => page?.turnTo('start'),
      End: () => page?.turnTo('end'),
      ArrowUp: isScrolled ? () => page.scrollBy(-LINE_PX) : undefined,
      ArrowDown: isScrolled ? () => page.scrollBy(LINE_PX) : undefined,
      Enter: target === mainRef.current || target === document.body ? () => (controls ? hideControls() : setControls(true)) : undefined,
    }[e.key];
    if (act) {
      e.preventDefault();
      act();
    } else if (e.key === 'Tab') setControls(true);
  };
  /** After the panels, which may have a use for it. */
  const onEscape = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || (e.target as Element).closest?.('.modal, .offcanvas')) return;
    if (!menu && !panel) return;
    e.preventDefault();
    if (menu) closeMenu();
    else closePanel();
  };
  const keys = useRef({ onKey, onEscape });
  useLayoutEffect(() => {
    keys.current = { onKey, onEscape };
  });
  useEffect(() => {
    // Before the player's own keys (engine.ts), which skip 15 seconds with the arrows.
    const first = (e: KeyboardEvent) => keys.current.onKey(e);
    const last = (e: KeyboardEvent) => keys.current.onEscape(e);
    window.addEventListener('keydown', first, true);
    window.addEventListener('keydown', last);
    return () => {
      window.removeEventListener('keydown', first, true);
      window.removeEventListener('keydown', last);
    };
  }, []);

  // --- Marks ---

  const { annotations } = notes;
  const { marks: audioMarks, remove: removeAudio } = useAudioMarks(sync, text);
  /** With the bookmarks made in the player. */
  const marks = useMemo<readonly ReaderMark[]>(() => (audioMarks.length ? [...annotations, ...audioMarks].sort(inBookOrder) : annotations), [annotations, audioMarks]);
  const removeMark = (id: string) => {
    const audio = audioMarks.find((m) => m.id === id)?.audio;
    if (audio) removeAudio(audio);
    else notes.remove(id);
  };
  const bookmarks = useMemo(
    () => {
      const page = surface.current;
      if (!view || !page) return [];
      // One made in the player is also on the page its sentence goes on, when it had been read that far.
      return marks.filter((a) => a.kind === 'bookmark' && (page.isPointShown(a.start) || (!!a.share && page.isPointShown(pointIn(page, a.start[0], a.share)))));
    },
    [marks, view],
  );
  const hasText = !!view && view.first <= view.last;
  const toggleBookmark = () => {
    if (!view) return;
    if (bookmarks.length) {
      const noted = bookmarks.filter((b) => b.note);
      if (noted.length && !window.confirm(bookmarks.length > 1 ? `Delete the ${bookmarks.length} bookmarks on this page?` : deleteQuestion(noted[0]))) return;
      return bookmarks.forEach((b) => removeMark(b.id));
    }
    let begins = '';
    for (let n = view.place.sentence; text && n < text.sentences.length && begins.length < view.offset + BOOKMARK_CHARS; n++) begins += `${text.sentences[n]} `;
    notes.addBookmark([view.place.sentence, view.offset], shorten(begins.slice(view.offset).trim(), BOOKMARK_CHARS));
  };

  const paint = useMemo<Paint>(() => ({ annotations, now: prefs.markSpoken ? now : -1, flash }), [annotations, prefs.markSpoken, now, flash]);

  // The bar at the top of an Android phone takes the color of the page.
  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]');
    const color = mainRef.current && getComputedStyle(mainRef.current).getPropertyValue('--ll-bg').trim();
    if (!meta || !color || prefs.theme === 'app') return;
    const before = meta.getAttribute('content') ?? '';
    meta.setAttribute('content', color);
    return () => meta.setAttribute('content', before);
  }, [prefs.theme]);

  // --- Rendering ---

  const playHere = useMemo(() => {
    if (!view || following || view.first > view.last) return -1;
    for (let n = view.place.sentence; n <= view.last; n++) if (canPlay(n)) return n;
    return -1;
  }, [view, following, canPlay]);
  const audioButtons = !following && (
    <AudioButtons
      onBack={
        now < 0
          ? undefined
          : () => {
              deselect();
              latest.current.following = true;
              setFollowing(true);
              follow(true);
            }
      }
      onPlayHere={playHere < 0 ? undefined : () => playFrom(playHere)}
    />
  );
  const isDark = prefs.theme === 'gray' || prefs.theme === 'black';
  const look = prefs.theme === 'app' ? {} : { 'data-reader-theme': prefs.theme, 'data-bs-theme': isDark ? 'dark' : 'light', 'data-surface': 'solid', 'data-button': button };
  const selected = menu?.selection;

  return (
    <main ref={mainRef} className={`reader${controls ? ' has-controls' : ''}${placed ? '' : ' is-opening'}`} tabIndex={-1} aria-label={title} {...look}>
      <AudioWatcher onTime={onTime} />
      <ReaderHeader
        title={title}
        chapter={chapter}
        open={panel && panel.name !== 'lookup' && panel.name !== 'note' ? panel.name : null}
        onOpen={(name) => (panel?.name === name ? closePanel() : openPanel({ name }))}
        onClose={onClose}
        onLeave={onLeave}
      />
      <BookmarkRibbon on={bookmarks.length > 0} disabled={!hasText} onToggle={toggleBookmark} />
      <ReaderPage content={content} prefs={prefs} paint={paint} start={startAt} surface={surface} handlers={handlers} />
      <button type="button" className="icon-btn reader-turn is-back" title="Previous page" aria-label="Previous page" disabled={view?.atStart} onClick={() => turn(-1)}>
        <i className="fas fa-chevron-left" aria-hidden="true"></i>
      </button>
      <button type="button" className="icon-btn reader-turn is-forward" title="Next page" aria-label="Next page" disabled={view?.atEnd} onClick={() => turn(1)}>
        <i className="fas fa-chevron-right" aria-hidden="true"></i>
      </button>
      <ReaderControls>
        {audioButtons}
        <BookSlider
          fraction={text && isReadHere ? fractionOf(text, now) : fraction}
          disabled={!text}
          describe={(at) => {
            if (!text) return '';
            const sentence = sentenceAtFraction(text, at);
            const name = chapters[chapterAt(chapters, placeOf(content, sentence))]?.title;
            return `${name ? `${name} · ` : ''}Location ${locationOf(text, sentence)}`;
          }}
          timeLeft={(at) => (text ? `${timeLeft(text.sentences.length, sentenceAtFraction(text, at))} left` : '')}
          onDrag={(at) => text && dragTo(sentenceAtFraction(text, at))}
          onDrop={(at) => text && dropAt(sentenceAtFraction(text, at))}
          onCancel={cancelDrag}
          onTurn={turn}
        />
      </ReaderControls>
      <ReaderFooter info={info()} percent={percent} onNextInfo={nextInfo}>
        {isPlaying && audioButtons}
      </ReaderFooter>
      <button type="button" className="visually-hidden-focusable reader-show" aria-expanded={controls} onClick={toggleByButton}>
        {controls ? 'Hide the controls' : 'Show the controls'}
      </button>
      <div className="visually-hidden" aria-live="polite">
        {said}
      </div>

      <div ref={panelsRef} className="reader-panels">
        {panel?.name === 'settings' && <SettingsPanel onClose={closePanel} />}
        {panel?.name === 'contents' && view && <ContentsPanel onClose={closePanel} content={content} place={view.place} onGo={goTo} />}
        {panel?.name === 'search' && <SearchPanel key={panel.query ?? ''} onClose={closePanel} content={content} initialQuery={panel.query} onGo={goTo} />}
        {panel?.name === 'notebook' && <NotebookPanel onClose={closePanel} content={content} notes={{ annotations: marks, change: notes.change, remove: removeMark }} onGo={goTo} />}
        {panel?.name === 'lookup' && <LookupPanel onClose={closePanel} text={panel.text} />}
        {panel?.name === 'note' && (
          <FootnotePanel
            onClose={closePanel}
            html={panel.html}
            onGo={() => {
              const { target } = panel;
              closePanel();
              jump(target);
            }}
          />
        )}
        {menu && selected && (
          <SelectionMenu
            key={menu.annotation?.id ?? `${selected.start.join('.')}-${selected.end.join('.')}`}
            onClose={closeMenu}
            selection={selected}
            annotation={menu.annotation}
            onPlay={
              canPlay(selected.start[0])
                ? () => {
                    closeMenu();
                    playFrom(selected.start[0]);
                  }
                : undefined
            }
            onHighlight={(color) => {
              if (menu.annotation) notes.change(menu.annotation.id, { color });
              else notes.addHighlight(selected.start, selected.end, selected.text, color);
            }}
            onNote={(note) => {
              if (menu.annotation) notes.change(menu.annotation.id, { note });
              else notes.addHighlight(selected.start, selected.end, selected.text, 'yellow', note);
            }}
            onRemove={() => {
              if (menu.annotation) notes.remove(menu.annotation.id);
            }}
            onLookup={(word) => {
              closeMenu();
              openPanel({ name: 'lookup', text: word });
            }}
            onSearch={(query) => {
              closeMenu();
              openPanel({ name: 'search', query });
            }}
          />
        )}
      </div>
    </main>
  );
}
