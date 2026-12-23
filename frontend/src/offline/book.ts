// The books saved for offline, in a cache of their own that the service worker
// serves them from (handleBook in public/sw.js). So the player asks for a book
// the same way whether it is online or not.

import { ebookContentUrl, ebookFileUrl, ebookSyncUrl } from '../api/endpoints';
import type { EbookContent, EbookSync } from '../api/types';
import { BOOK_CACHE_NAME } from './store';

const AT_ONCE = 6;

const pathOf = (request: Request) => new URL(request.url).pathname;
const openCache = () => caches.open(BOOK_CACHE_NAME);

async function ask(url: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' }, ...init });
  if (!response.ok || response.redirected) throw new Error(`HTTP ${response.status} for ${url}`);
  return response;
}

async function savedSync(cache: Cache, url: string): Promise<EbookSync | null> {
  const saved = await cache.match(url, { ignoreVary: true });
  return saved ? ((await saved.json()) as EbookSync) : null;
}

/** Delete what is saved of books other than those with these ids. */
async function keepOnly(cache: Cache, ids: ReadonlySet<number>) {
  const old = (await cache.keys()).filter((key) => {
    const id = pathOf(key).match(/^\/api\/ebooks\/(\d+)\//)?.[1];
    return id !== undefined && !ids.has(Number(id));
  });
  await Promise.all(old.map((key) => cache.delete(key, { ignoreVary: true })));
}

/** Of every playlist whose book is saved: [address, what is saved]. */
async function allSyncs(cache: Cache): Promise<Array<[string, EbookSync]>> {
  const urls = (await cache.keys()).map(pathOf).filter((path) => path.endsWith('/ebook/sync/'));
  const syncs = await Promise.all(urls.map(async (url) => [url, await savedSync(cache, url)] as const));
  return syncs.filter((entry): entry is [string, EbookSync] => entry[1] !== null);
}

/** One change to the saved books at a time, so none deletes what another is adding. */
let last: Promise<unknown> = Promise.resolve();

function next<T>(change: (cache: Cache) => Promise<T>): Promise<T> {
  const result = last.then(async () => change(await openCache()));
  last = result.catch(() => {});
  return result;
}

/**
 * Save the playlist's book, its pictures and its fonts, or bring what is saved
 * up to date: that may mean another book, or none.
 */
export async function saveBook(playlistId: number): Promise<void> {
  if (typeof caches === 'undefined') throw new Error('No offline storage');
  await next((cache) => save(cache, playlistId));
}

async function save(cache: Cache, playlistId: number): Promise<void> {
  const url = ebookSyncUrl(playlistId);
  // 'reload': not the saved copy, however slow the server is.
  const answer = await ask(url, { cache: 'reload' });
  const { id } = (await answer.clone().json()) as EbookSync;
  if (id === null) return remove(cache, playlistId);

  const saved = await cache.match(ebookContentUrl(id), { ignoreVary: true });
  let content = saved && ((await saved.json()) as EbookContent);
  // An older version of the app saved it without `contents`. It stays until the
  // new one is here; 'reload', or the service worker answers with it.
  if (!content?.contents) {
    const newest = await ask(ebookContentUrl(id), content ? { cache: 'reload' } : undefined);
    await cache.put(ebookContentUrl(id), newest.clone());
    content = (await newest.json()) as EbookContent;
  }
  const { files } = content;
  const missing: string[] = [];
  for (let n = 0; n < files; n++) {
    if (!(await cache.match(ebookFileUrl(id, n), { ignoreVary: true }))) missing.push(ebookFileUrl(id, n));
  }
  const fetchMissing = async () => {
    for (let file = missing.pop(); file; file = missing.pop()) {
      // One the book has wrong (gone, or too big) is missing online, too.
      const response = await fetch(file, { credentials: 'same-origin' });
      if (response.ok) await cache.put(file, response);
      else if (response.status !== 404) throw new Error(`HTTP ${response.status} for ${file}`);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, fetchMissing));
  // Last, so the book saved before stays in use until this one is complete.
  await cache.put(url, answer);
  await keepOnly(cache, new Set((await allSyncs(cache)).map(([, sync]) => sync.id!)));
}

async function remove(cache: Cache, playlistId: number) {
  await cache.delete(ebookSyncUrl(playlistId), { ignoreVary: true });
  await keepOnly(cache, new Set((await allSyncs(cache)).map(([, sync]) => sync.id!)));
}

/** Remove what is saved of the playlist's book, if anything. */
export async function removeBook(playlistId: number): Promise<void> {
  if (typeof caches !== 'undefined') await next((cache) => remove(cache, playlistId));
}

/** Remove the books none of whose tracks are saved (any more). */
export async function tidyBooks(savedTracks: ReadonlySet<number>): Promise<void> {
  if (typeof caches === 'undefined') return;
  await next(async (cache) => {
    const ids = new Set<number>();
    for (const [url, sync] of await allSyncs(cache)) {
      if ([...sync.tracks.map((t) => t.track_id), ...sync.waiting].some((id) => savedTracks.has(id))) ids.add(sync.id!);
      else await cache.delete(url, { ignoreVary: true });
    }
    await keepOnly(cache, ids);
  });
}
