// Where the user's friends are in an audiobook they share, playing or not: their
// pictures on the user's own progress bar (BookProgress.tsx), and by the
// full-screen player's while they are in the same track. Pointing at one says
// where they are, with a way to go there.

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Overlay, Popover } from 'react-bootstrap';
import { getPlaylistFriends } from '../../api/endpoints';
import type { BookPlace } from '../../api/types';
import { formatLong } from '../../lib/format';
import { MENU_POPPER } from '../../lib/menu';
import Avatar from '../Avatar';
import { clusterMarkers, MARKER_SIZE, STACK_STEP, STACKED } from './markers';

/** Friends go on listening while the page is open. */
const RELOAD_MS = 60_000;
/** Time to get from the picture to what it opened. */
const CLOSE_MS = 200;

const NOBODY: BookPlace[] = [];

/** The friends who have a place in the book, unless the user hides them. `version`: changes when that or whom it is shared with may have. */
export function useFriendPlaces(playlistId: number | null, version = 0): BookPlace[] {
  const [found, setFound] = useState<{ playlistId: number; people: BookPlace[] } | null>(null);
  useEffect(() => {
    if (playlistId === null) return;
    let controller = new AbortController();
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      controller.abort();
      controller = new AbortController();
      getPlaylistFriends(playlistId, { signal: controller.signal })
        // Whoever hasn't started, or keeps it private, isn't anywhere.
        .then((res) => setFound({ playlistId, people: res.people.filter((p) => (p.status === 'started' || p.status === 'finished') && p.duration > 0) }))
        // Offline: what was there is still the last that is known.
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, RELOAD_MS);
    document.addEventListener('visibilitychange', load);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
    };
  }, [playlistId, version]);
  return found && found.playlistId === playlistId ? found.people : NOBODY;
}

/** Less than this apart is the same place (seconds). */
const SAME_PLACE = 5;

function aheadText(seconds: number): string {
  if (Math.abs(seconds) < SAME_PLACE) return 'Same place as you';
  return `${formatLong(Math.abs(seconds))} ${seconds > 0 ? 'ahead of' : 'behind'} you`;
}

function placeText({ status, chapter, chapter_count, elapsed, duration }: BookPlace): string {
  if (status === 'finished') return 'Finished';
  return `Segment ${chapter} of ${chapter_count} · ${formatLong(duration - elapsed)} left`;
}

function Marker({ people, at, aheadOf, onJump }: { people: BookPlace[]; at: number } & Pick<Props, 'aheadOf' | 'onJump'>) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const closing = useRef<number | undefined>(undefined);
  const touched = useRef(false);
  useEffect(() => () => window.clearTimeout(closing.current), []);

  const show = () => {
    window.clearTimeout(closing.current);
    setOpen(true);
  };
  /** From what closes with the popover. */
  const giveBackFocus = () => {
    if (rootRef.current?.contains(document.activeElement)) buttonRef.current?.focus({ preventScroll: true });
  };
  const stacked = people.length > STACKED ? people.slice(0, STACKED - 1) : people;
  const more = people.length - stacked.length;
  return (
    <span
      ref={rootRef}
      className="friend-marker"
      style={{ left: `${at * 100}%` }}
      onPointerEnter={(e) => e.pointerType === 'mouse' && show()}
      onPointerLeave={(e) => {
        if (e.pointerType !== 'mouse') return;
        window.clearTimeout(closing.current);
        // Whoever got there with the keyboard stays.
        closing.current = window.setTimeout(() => !rootRef.current?.querySelector(':focus-visible') && setOpen(false), CLOSE_MS);
      }}
      onBlur={(e) => e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-label={people.map((p) => `${p.username}: ${placeText(p)}, ${aheadText(aheadOf(p))}`).join('; ')}
        onPointerDown={(e) => {
          touched.current = e.pointerType !== 'mouse';
        }}
        onClick={(e) => {
          // The mouse has opened it by pointing at it.
          if (open && (touched.current || e.detail === 0)) setOpen(false);
          else show();
        }}
      >
        {stacked.map((p, i) => (
          <span key={p.id} style={{ marginLeft: i ? STACK_STEP - MARKER_SIZE : 0 }}>
            <Avatar name={p.username} url={p.avatar_url} color={p.avatar_color} size={MARKER_SIZE} />
          </span>
        ))}
        {more > 0 && (
          <span className="friend-marker-more" style={{ marginLeft: STACK_STEP - MARKER_SIZE }} aria-hidden="true">
            +{more}
          </span>
        )}
      </button>
      {/* In the marker, so that Tab leads from the picture into it. */}
      <Overlay
        show={open}
        target={buttonRef}
        container={rootRef}
        placement="top"
        rootClose
        // A click on the picture is the picture's to answer.
        onHide={(e) => {
          if (e.type === 'click' && buttonRef.current?.contains(e.target as Node)) return;
          if (e.type !== 'click') giveBackFocus();
          setOpen(false);
        }}
        popperConfig={MENU_POPPER}
        transition={false}
      >
        {/* It can have the focus, or a click on its text or scrollbar would take that elsewhere and close it. */}
        <Popover className="friend-places" tabIndex={-1}>
          <Popover.Body as="ul">
            {people.map((p) => (
              <li key={p.id}>
                <Avatar name={p.username} url={p.avatar_url} color={p.avatar_color} size={36} />
                <span className="flex-grow-1 min-w-0">
                  <span className="d-block fw-semibold text-truncate">{p.username}</span>
                  <span className="d-block text-muted small">{placeText(p)}</span>
                  <span className="d-block text-muted small">{aheadText(aheadOf(p))}</span>
                </span>
                {p.track_id !== null && (
                  <button
                    type="button"
                    className="btn btn-sm btn-secondary flex-shrink-0"
                    aria-label={`Jump to where ${p.username} is`}
                    onClick={() => {
                      giveBackFocus();
                      setOpen(false);
                      onJump(p);
                    }}
                  >
                    Jump here
                  </button>
                )}
              </li>
            ))}
          </Popover.Body>
        </Popover>
      </Overlay>
    </span>
  );
}

interface Props {
  places: BookPlace[];
  /** How far along the bar a friend is, from 0 to 1; without it the bar is the whole book. */
  fractionOf?: (place: BookPlace) => number;
  /** By how many seconds a friend is further than the user; negative when they are behind. */
  aheadOf: (place: BookPlace) => number;
  onJump: (place: BookPlace) => void;
}

/** Lies over the bar it is next to. */
export default function FriendMarkers({ places, fractionOf, aheadOf, onJump }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const row = ref.current;
    if (!row) return;
    const measure = () => setWidth(row.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="friend-markers" ref={ref} role="group" aria-label="Friends in this book">
      {clusterMarkers(places, width, fractionOf).map(({ people, at }) => (
        <Marker key={people[0].id} people={people} at={at} aheadOf={aheadOf} onJump={onJump} />
      ))}
    </div>
  );
}
