// What the host of a shared session has coming up, for the guests to see. The
// session says when that changes (queue_key), and only then is it asked for.

import { useEffect, useState } from 'react';
import { ApiError } from '../api/client';
import { getSessionQueue } from '../api/endpoints';
import type { JoinedSession, QueuedTrack, SessionQueue } from '../api/types';
import type { PlayableTrack, PlayerApi } from '../player/context';

export const QUEUE_RETRY_MS = 5000;
/** The key doesn't tell of everything, such as a chapter's new name. */
export const QUEUE_REFRESH_MS = 60_000;

/** null until it is known. The one before stays while the next is on its way. */
export function useSessionQueue(session: JoinedSession | null): SessionQueue | null {
  const [loaded, setLoaded] = useState<{ sessionId: number; queue: SessionQueue } | null>(null);
  const sessionId = session?.id;
  const key = session?.queue_key;
  useEffect(() => {
    if (sessionId === undefined) return setLoaded(null);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      getSessionQueue(sessionId, { signal: controller.signal }).then(
        (queue) => {
          if (controller.signal.aborted) return;
          setLoaded({ sessionId, queue });
          timer = setTimeout(load, QUEUE_REFRESH_MS);
        },
        (err: unknown) => {
          // A session that is over ends by itself (follower.ts).
          if (controller.signal.aborted || (err instanceof ApiError && err.status < 500)) return;
          timer = setTimeout(load, QUEUE_RETRY_MS);
        },
      );
    };
    load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [sessionId, key]);
  return loaded && loaded.sessionId === sessionId ? loaded.queue : null;
}

/** Only to look at. */
const shown = (track: QueuedTrack): PlayableTrack => ({ ...track, stream_url: '', is_owner: false });

export interface GuestList extends Pick<PlayerApi, 'queue' | 'queueIndex' | 'upNext'> {
  /** `queue` is all of a book, rather than what plays and the rest of the playlist. */
  hasChapters: boolean;
}

/** The player's lists, as the host has them. */
export function listFor(track: PlayableTrack | null, answer: SessionQueue | null): GuestList {
  if (!track) return { queue: [], queueIndex: -1, upNext: [], hasChapters: false };
  let { up_next: upNext, rest } = answer ?? { up_next: [], rest: [] };
  if (answer && answer.track_id !== track.id) {
    // The guest's player went on to the next track before the host's said so.
    if (upNext[0]?.id === track.id) upNext = upNext.slice(1);
    else if (rest[0]?.id === track.id) rest = rest.slice(1);
  }
  const chapters = answer?.chapters ?? [];
  // Where the host is in the book: before what follows. That isn't what plays
  // while it is a chapter queued by hand. (Shuffled, it is no book.)
  const place = (rest.length ? chapters.findIndex((t) => t.id === rest[0].id) : chapters.length) - 1;
  const hasChapters = place >= 0 && chapters.some((t) => t.id === track.id) && rest.every((t, i) => chapters[place + 1 + i]?.id === t.id);
  return {
    queue: hasChapters ? chapters.map(shown) : [track, ...rest.map(shown)],
    queueIndex: hasChapters ? place : 0,
    upNext: upNext.map(shown),
    hasChapters,
  };
}
