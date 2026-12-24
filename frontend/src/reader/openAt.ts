// Where the e-reader is to open next, instead of where the reader was: a
// bookmark was picked while it was closed (player/BookmarksModal.tsx).

import type { EbookPoint } from '../api/types';

/** After this long it was for something that didn't open. */
const LASTS_MS = 60_000;

let next: { ebookId: number; point: EbookPoint; at: number } | null = null;

export function openNextAt(ebookId: number, point: EbookPoint): void {
  next = { ebookId, point, at: Date.now() };
}

/** For the reader of a book that opens; it stays until forgetOpenAt(). */
export const openAt = (ebookId: number): EbookPoint | null =>
  next?.ebookId === ebookId && Date.now() - next.at < LASTS_MS ? next.point : null;

export function forgetOpenAt(): void {
  next = null;
}
