// The bookmarks made in the player, as marks in the book. Only in chapters that
// are lined up: elsewhere it isn't known which sentence they are at.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../api/client';
import { deleteBookmark, listBookmarks } from '../api/endpoints';
import type { Bookmark, EbookAnnotation, EbookSync } from '../api/types';
import { useToast } from '../components/Toasts';
import { cueAt } from '../player/readalong';
import { shorten, type BookText } from './bookText';

const TEXT_CHARS = 120;

/** Something marked in the book. Of a bookmark made in the player `note` is its name. */
export interface ReaderMark extends EbookAnnotation {
  audio?: Bookmark;
  /** How much of its sentence had been read by then, 0 to 1. */
  share?: number;
}

export function audioMarks(bookmarks: readonly Bookmark[], sync: EbookSync, text: BookText | null): ReaderMark[] {
  const cues = new Map(sync.tracks.map((t) => [t.track_id, t.cues]));
  return bookmarks.flatMap((audio) => {
    const list = (audio.track && cues.get(audio.track.id)) || [];
    const at = cueAt(list, audio.position);
    if (at < 0) return [];
    const [sentence, start] = list[at];
    const end = list[at + 1]?.[1] ?? start;
    const share = end > start ? Math.min(Math.max((audio.position - start) / (end - start), 0), 0.999) : 0;
    return [{
      id: `audio-${audio.id}`, kind: 'bookmark' as const, start: [sentence, 0], end: [sentence, 0], color: 'yellow' as const,
      note: audio.name, text: shorten(text?.sentences[sentence] ?? '', TEXT_CHARS), created_at_ms: 0, updated_at_ms: 0, audio, share,
    }];
  });
}

/** The user's, as far as they are in this book; none while the server can't be reached. */
export function useAudioMarks(sync: EbookSync, text: BookText | null): { marks: ReaderMark[]; remove: (bookmark: Bookmark) => void } {
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const toast = useToast();
  /** Goes up when an answer that is on its way is no longer wanted. */
  const asked = useRef(0);
  useEffect(() => {
    const load = () => {
      const mine = ++asked.current;
      listBookmarks({ quiet401: true }).then(
        (list) => mine === asked.current && setBookmarks(list),
        // Offline: the book's own are there.
        (err: unknown) => err instanceof ApiError && console.error('Failed to load the bookmarks', err),
      );
    };
    const onVisible = () => document.visibilityState === 'visible' && load();
    load();
    window.addEventListener('online', load);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      asked.current++;
      window.removeEventListener('online', load);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  const remove = useCallback((bookmark: Bookmark) => {
    asked.current++;
    setBookmarks((list) => list.filter((b) => b.id !== bookmark.id));
    deleteBookmark(bookmark.id).catch((err: unknown) => {
      // Deleted already, on another device.
      if (err instanceof ApiError && err.status === 404) return;
      console.error('Failed to delete the bookmark', err);
      setBookmarks((list) => [...list.filter((b) => b.id !== bookmark.id), bookmark]);
      toast("Couldn't delete the bookmark. Try again.", 'error');
    });
  }, [toast]);
  const marks = useMemo(() => audioMarks(bookmarks, sync, text), [bookmarks, sync, text]);
  return { marks, remove };
}
