// The book of what is playing, for the full-screen player.

import { useCallback, useEffect, useState } from 'react';
import { usePolling } from '../lib/usePolling';
import { bookKey, keptBook, loadBook, type LoadedBook } from './playerText';

const POLL_MS = 20_000;
/** How long to show nothing while it isn't known whether there is a book. */
const PATIENCE_MS = 5000;

/**
 * The book of the playlist, or of a track that is played on its own. It is
 * asked for again for every track, while the track is still to be lined up,
 * and when (part of) that fails. `loading` is only for as long as waiting for it is
 * better than showing the transcript. `reload` is for when the book turns out
 * to have been replaced.
 */
export function useBook(playlistId: number | undefined, trackId: number | undefined): { loading: boolean; book: LoadedBook | null; reload: () => void } {
  const key = bookKey(playlistId, trackId);
  const [loaded, setLoaded] = useState(() => keptBook(key));
  const [failed, setFailed] = useState(false);
  /** What there has been no answer about in time. */
  const [given, setGiven] = useState('');

  const apply = useCallback((book: LoadedBook) => {
    setLoaded(book);
    setFailed(false);
  }, []);
  const load = useCallback(() => loadBook(playlistId, trackId!), [playlistId, trackId]);

  useEffect(() => {
    if (trackId === undefined) return;
    let left = false;
    const timer = window.setTimeout(() => setGiven(key), PATIENCE_MS);
    load()
      .then((book) => !left && apply(book))
      .catch((err) => {
        if (left) return;
        console.error('Failed to load the book', err);
        setFailed(true);
        setGiven(key);
      })
      .finally(() => window.clearTimeout(timer));
    return () => {
      left = true;
    };
  }, [key, trackId, load, apply]);

  const reload = useCallback(() => {
    load().then(apply, () => setFailed(true));
  }, [load, apply]);

  const book = loaded?.key === key ? loaded : keptBook(key);
  const waiting = !!book && trackId !== undefined && book.sync.waiting.includes(trackId);
  const incomplete = !!book && book.sync.id !== null && !book.content;
  usePolling(trackId !== undefined && (waiting || incomplete || failed), POLL_MS, load, apply);
  return { loading: trackId !== undefined && !book && given !== key, book, reload };
}
