// The book of what is playing, for the full-screen player.

import { useCallback, useEffect, useState } from 'react';
import { getEbookContent, getEbookSync, getTrackEbookSync } from '../api/endpoints';
import type { EbookContent, EbookSync } from '../api/types';
import { usePolling } from '../lib/usePolling';

const POLL_MS = 20_000;
/** How long to show nothing while it isn't known whether there is a book. */
const PATIENCE_MS = 5000;

/** The last book opened: megabytes, and the same for every track of a playlist. */
let kept: EbookContent | null = null;

interface Book {
  /** null when there is no book, or none of it is lined up yet. */
  content: EbookContent | null;
  sync: EbookSync;
}

async function loadBook(playlistId: number | undefined, trackId: number, signal?: AbortSignal): Promise<Book> {
  const sync = await (playlistId === undefined ? getTrackEbookSync(trackId, { signal }) : getEbookSync(playlistId, { signal }));
  if (sync.id === null || !sync.tracks.length) return { content: null, sync };
  const content = kept?.id === sync.id ? kept : await getEbookContent(sync.id, { signal });
  kept = content;
  return { content, sync };
}

/**
 * The book of the playlist, or of a track that is played on its own. It is
 * asked for again for every track, while the track is still to be lined up,
 * and when that fails. `loading` is only for as long as waiting for it is
 * better than showing the transcript.
 */
export function useBook(playlistId: number | undefined, trackId: number | undefined): { loading: boolean; book: Book | null } {
  const key = playlistId !== undefined ? `playlist ${playlistId}` : `track ${trackId}`;
  const [loaded, setLoaded] = useState<(Book & { key: string }) | null>(null);
  const [failed, setFailed] = useState(false);
  /** What there has been no answer about in time. */
  const [given, setGiven] = useState('');

  const apply = useCallback((book: Book & { key: string }) => {
    setLoaded(book);
    setFailed(false);
  }, []);
  const load = useCallback(
    async (signal?: AbortSignal) => ({ key, ...(await loadBook(playlistId, trackId!, signal)) }),
    [key, playlistId, trackId],
  );

  useEffect(() => {
    if (trackId === undefined) return;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => setGiven(key), PATIENCE_MS);
    load(ctrl.signal)
      .then(apply)
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        console.error('Failed to load the book', err);
        setFailed(true);
        setGiven(key);
      })
      .finally(() => window.clearTimeout(timer));
    return () => ctrl.abort();
  }, [key, trackId, load, apply]);

  const book = loaded?.key === key ? loaded : null;
  const waiting = !!book && trackId !== undefined && book.sync.waiting.includes(trackId);
  usePolling(trackId !== undefined && (waiting || failed), POLL_MS, load, apply);
  return { loading: trackId !== undefined && !book && given !== key, book };
}
