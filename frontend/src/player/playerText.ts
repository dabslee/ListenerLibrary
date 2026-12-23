// The transcript and the book of what is playing. The last ones are kept, so
// that the full-screen player has its text as soon as it opens; it asks for
// them again then, as they may have changed.

import { getEbookContent, getEbookSync, getTrackEbookSync, getTranscriptSegments } from '../api/endpoints';
import type { EbookContent, EbookSync, TranscriptSegment } from '../api/types';

export interface LoadedTranscript {
  trackId: number;
  segments: TranscriptSegment[];
}

export interface LoadedBook {
  key: string;
  /** null when there is no book, or none of it is lined up yet. */
  content: EbookContent | null;
  sync: EbookSync;
}

const kept: { transcript: LoadedTranscript | null; book: LoadedBook | null; content: EbookContent | null } = {
  transcript: null,
  book: null,
  // Megabytes, and the same for every track of a playlist.
  content: null,
};

export const keptTranscript = (trackId: number | undefined) => (kept.transcript?.trackId === trackId ? kept.transcript : null);
export const keptBook = (key: string) => (kept.book?.key === key ? kept.book : null);

/** For the next listener on this device. */
export function forgetPlayerText() {
  kept.transcript = kept.book = kept.content = null;
  running.clear();
}

const running = new Map<string, Promise<unknown>>();

/** Whoever asks while it is already being loaded gets the same answer. */
function once<T>(name: string, load: () => Promise<T>, keep: (answer: T) => void): Promise<T> {
  const already = running.get(name) as Promise<T> | undefined;
  if (already) return already;
  const isRunning = () => running.get(name) === promise; // not when it was forgotten since
  const promise = load()
    .then((answer) => {
      if (isRunning()) keep(answer);
      return answer;
    })
    .finally(() => {
      if (isRunning()) running.delete(name);
    });
  running.set(name, promise);
  return promise;
}

export const loadTranscript = (trackId: number): Promise<LoadedTranscript> =>
  once(
    `transcript ${trackId}`,
    async () => {
      const data = await getTranscriptSegments(trackId);
      return { trackId, segments: data.status === 'success' ? data.transcript : [] };
    },
    (transcript) => (kept.transcript = transcript),
  );

/** A playlist's tracks share a book. */
export const bookKey = (playlistId: number | undefined, trackId: number | undefined) =>
  playlistId !== undefined ? `playlist ${playlistId}` : `track ${trackId}`;

export function loadBook(playlistId: number | undefined, trackId: number): Promise<LoadedBook> {
  const key = bookKey(playlistId, trackId);
  return once(
    key,
    async () => {
      const sync = await (playlistId === undefined ? getTrackEbookSync(trackId) : getEbookSync(playlistId));
      const hasBook = sync.id !== null && sync.tracks.length > 0;
      const content = !hasBook ? null : kept.content?.id === sync.id ? kept.content : await getEbookContent(sync.id!);
      return { key, content, sync };
    },
    (book) => {
      kept.book = book;
      kept.content = book.content ?? kept.content;
    },
  );
}
