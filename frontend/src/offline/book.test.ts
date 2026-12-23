import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { removeBook, saveBook, tidyBooks } from './book';

const stored = new Map<string, Response>();
const cache = {
  match: async (key: string | Request) => stored.get(pathOf(key))?.clone(),
  put: async (key: string | Request, response: Response) => void stored.set(pathOf(key), response),
  delete: async (key: string | Request) => stored.delete(pathOf(key)),
  keys: async () => [...stored.keys()].map((path) => new Request(`https://ll.example${path}`)),
};
const pathOf = (key: string | Request) => (typeof key === 'string' ? key : new URL(key.url).pathname);

/** playlist id -> its book on the server */
let books: Record<number, { id: number; tracks: number[]; waiting?: number[] } | undefined>;
const FILES = 2;
const server = vi.fn(async (url: string, _init?: RequestInit) => {
  const playlist = url.match(/playlists\/(\d+)\//)?.[1];
  if (playlist) {
    const book = books[Number(playlist)];
    return Response.json({
      id: book?.id ?? null,
      tracks: (book?.tracks ?? []).map((track_id) => ({ track_id, cues: [] })),
      waiting: book?.waiting ?? [],
    });
  }
  if (url.endsWith('/content/')) return Response.json({ files: FILES, contents: [] });
  return url.endsWith('/files/1/') ? new Response('', { status: 404 }) : new Response('picture');
});

beforeEach(() => {
  stored.clear();
  books = { 3: { id: 7, tracks: [1], waiting: [2] } };
  server.mockClear();
  vi.stubGlobal('caches', { open: async () => cache });
  vi.stubGlobal('fetch', server);
});
afterEach(() => vi.unstubAllGlobals());

const syncOf = (playlist: number) => `/api/playlists/${playlist}/ebook/sync/`;
const saved = (id: number) => [`/api/ebooks/${id}/content/`, `/api/ebooks/${id}/files/0/`];
const paths = () => [...stored.keys()].sort();

describe('a book saved for offline', () => {
  it('has its text, times and files where the service worker looks', async () => {
    await saveBook(3);
    expect(paths()).toEqual([...saved(7), syncOf(3)]);
    // The server's own answer, however slow: the worker would give the saved one.
    expect(server.mock.calls[0]).toEqual([syncOf(3), expect.objectContaining({ cache: 'reload' })]);
  });

  it('is brought up to date without fetching again what never changes', async () => {
    await saveBook(3);
    server.mockClear();
    books[3] = { id: 7, tracks: [1, 2] };
    await saveBook(3);
    expect(server.mock.calls.map(([url]) => url)).toEqual([syncOf(3), '/api/ebooks/7/files/1/']);
    expect((await stored.get(syncOf(3))!.clone().json()).tracks).toHaveLength(2);
  });

  it('gets the table of contents that an older version of the app saved it without', async () => {
    await saveBook(3);
    const url = '/api/ebooks/7/content/';
    const old = { files: FILES, documents: [] };
    stored.set(url, Response.json(old));
    server.mockClear();
    server.mockImplementationOnce(server.getMockImplementation()!).mockRejectedValueOnce(new TypeError('offline'));
    await expect(saveBook(3)).rejects.toThrow('offline');
    expect(await stored.get(url)!.clone().json()).toEqual(old);

    await saveBook(3);
    // Past the service worker, which would answer with the saved one.
    expect(server.mock.calls.at(-2)).toEqual([url, expect.objectContaining({ cache: 'reload' })]);
    expect((await stored.get(url)!.clone().json()).contents).toEqual([]);
    server.mockClear();
    await saveBook(3);
    expect(server.mock.calls.map(([asked]) => asked)).not.toContain(url);
  });

  it('is replaced by another one, also while the first is being saved', async () => {
    const first = saveBook(3);
    books[3] = { id: 8, tracks: [1] };
    await Promise.all([first, saveBook(3)]);
    expect(paths()).toEqual([...saved(8), syncOf(3)]);
  });

  it('goes when the server says that there is none, but not when it says nothing', async () => {
    await saveBook(3);
    server.mockResolvedValueOnce(new Response('', { status: 502 }));
    await expect(saveBook(3)).rejects.toThrow('502');
    expect(paths()).toHaveLength(3);
    books[3] = undefined;
    await saveBook(3);
    expect(paths()).toEqual([]);
  });

  it('stays in use until the one that replaces it is complete', async () => {
    await saveBook(3);
    books[3] = { id: 8, tracks: [1] };
    server.mockImplementationOnce(server.getMockImplementation()!).mockRejectedValueOnce(new TypeError('offline'));
    await expect(saveBook(3)).rejects.toThrow('offline');
    expect(paths()).toEqual([...saved(7), syncOf(3)]);
  });

  it('is removed without touching another playlist’s', async () => {
    books[4] = { id: 9, tracks: [5] };
    await saveBook(3);
    await saveBook(4);
    await removeBook(3);
    expect(paths()).toEqual([...saved(9), syncOf(4)]);
  });

  it('goes with the last of its tracks', async () => {
    books[4] = { id: 9, tracks: [5] };
    await saveBook(3);
    await saveBook(4);
    await tidyBooks(new Set([2, 5]));
    expect(paths()).toHaveLength(6);
    await tidyBooks(new Set([5]));
    expect(paths()).toEqual([...saved(9), syncOf(4)]);
    await tidyBooks(new Set());
    expect(paths()).toEqual([]);
  });
});
