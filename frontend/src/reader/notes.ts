// The reader's highlights, notes and bookmarks in a book, and where they are in
// it. They belong to the account; this device keeps a copy, so they also work
// offline, and what the server doesn't have yet is sent when it can be.

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ApiError } from '../api/client';
import { deleteEbookAnnotation, getEbookNotes, putEbookAnnotation, putEbookReading } from '../api/endpoints';
import type { EbookAnnotation, EbookContent, EbookPoint, EbookReading, HighlightColor } from '../api/types';
import { textFinder, type FindText } from './carry';

export interface BookNotes {
  /** In the book's order. */
  annotations: readonly EbookAnnotation[];
  /** Where they were when the book was opened, once that is known; undefined until then. */
  opened: EbookReading | null | undefined;
  /** Where they have been since on another device, once this one hears of it. */
  elsewhere: EbookReading | null;
  /** The server doesn't have this book anymore: it was replaced or removed. */
  gone: boolean;
  /** Something the reader has to know. A new object each time. */
  problem: { text: string } | null;
  addHighlight(start: EbookPoint, end: EbookPoint, text: string, color: HighlightColor, note?: string): EbookAnnotation;
  addBookmark(at: EbookPoint, text: string): EbookAnnotation;
  change(id: string, changes: Partial<Pick<EbookAnnotation, 'color' | 'note'>>): void;
  remove(id: string): void;
  /** Tell where the reader is now. Saved a moment later. */
  setReading(reading: Omit<EbookReading, 'recorded_at_ms'>): void;
}

const PREFIX = 'll-notes-';
/** How long the server may take to say where the reader was. */
export const OPENING_MS = 2000;
export const READING_DELAY_MS = 2000;
/** While the book follows the audio, the audio's own position is enough. */
export const FOLLOWING_DELAY_MS = 30_000;
export const RETRY_MS = 30_000;
/** Coming back to the app after this long asks for what other devices changed. */
const STALE_MS = 60_000;
const TIMEOUT_MS = 15_000;
/** What the server takes, of a note and of the text it is about. */
export const MAX_NOTE_CHARS = 10_000;
/** The server will say no again. */
const REFUSED = [400, 409, 410, 413, 422];
const isGone = (err: unknown) => err instanceof ApiError && err.status === 404;

/** What is in localStorage, for each account and book. */
interface Saved {
  annotations: EbookAnnotation[];
  /** The ids of those the server doesn't have like this yet. */
  unsent: string[];
  /** The ids of those it still has to delete. */
  deleted: string[];
  /** When the server was told about a change: an answer it was already giving doesn't know. */
  told: Record<string, number>;
  reading: EbookReading | null;
  readingUnsent: boolean;
  /** The playlist it is the book of, to know the book it is replaced with. */
  playlist: number | null;
  /** The server doesn't have it anymore. What is unsent waits for the book that replaces it. */
  gone: boolean;
}

const NOTHING: Saved = { annotations: [], unsent: [], deleted: [], told: {}, reading: null, readingUnsent: false, playlist: null, gone: false };

/** What is left when nobody is logged in. */
const onlyUnsent = (saved: Saved): Saved => ({ ...saved, annotations: saved.annotations.filter((a) => saved.unsent.includes(a.id)) });
const hasUnsent = (saved: Saved) => saved.unsent.length > 0 || saved.deleted.length > 0 || saved.readingUnsent;

function parse(raw: string | null): Saved | null {
  try {
    const saved = JSON.parse(raw ?? 'null') as Partial<Saved> | null;
    if (!saved || !Array.isArray(saved.annotations)) return null;
    return {
      annotations: saved.annotations,
      unsent: Array.isArray(saved.unsent) ? saved.unsent : [],
      deleted: Array.isArray(saved.deleted) ? saved.deleted : [],
      told: saved.told ?? {},
      reading: saved.reading ?? null,
      readingUnsent: saved.readingUnsent === true,
      playlist: saved.playlist ?? null,
      gone: saved.gone === true,
    };
  } catch {
    return null; // not JSON
  }
}

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // no storage
  }
}

const without = (ids: readonly string[], id: string) => ids.filter((x) => x !== id);
const newest = (a: EbookReading | null, b: EbookReading | null) => (!a || (b && b.recorded_at_ms > a.recorded_at_ms) ? b : a);

/**
 * `theirs` with our changes that it doesn't have: what is unsent, and what is
 * `newer` with us though the server has it.
 */
function merge(theirs: Saved, ours: Saved, newer: (id: string) => boolean): Saved {
  const byId = new Map(theirs.annotations.map((a) => [a.id, a]));
  const ourUnsent = new Set(ours.unsent);
  const unsent = new Set(theirs.unsent.filter((id) => ourUnsent.has(id) || !newer(id)));
  const deleted = new Set([...theirs.deleted.filter((id) => !newer(id)), ...ours.deleted]);
  const oursById = new Map(ours.annotations.map((a) => [a.id, a]));
  for (const id of byId.keys()) if (deleted.has(id) || (newer(id) && !oursById.has(id))) byId.delete(id);
  for (const [id, annotation] of oursById) {
    if ((!ourUnsent.has(id) && !newer(id)) || deleted.has(id)) continue;
    const other = byId.get(id);
    if (other && other.updated_at_ms >= annotation.updated_at_ms) continue;
    byId.set(id, annotation);
    if (ourUnsent.has(id)) unsent.add(id);
  }
  const reading = newest(theirs.reading, ours.reading);
  return {
    annotations: [...byId.values()],
    unsent: [...unsent].filter((id) => byId.has(id)),
    deleted: [...deleted],
    told: { ...theirs.told, ...ours.told },
    reading,
    readingUnsent: reading !== null && reading === ours.reading ? ours.readingUnsent : theirs.readingUnsent,
    playlist: ours.playlist ?? theirs.playlist,
    gone: theirs.gone,
  };
}

const sameNote = (a: EbookAnnotation, b: EbookAnnotation) =>
  a.updated_at_ms === b.updated_at_ms && a.kind === b.kind && a.color === b.color && a.note === b.note && a.text === b.text &&
  String([a.start, a.end]) === String([b.start, b.end]);

export const inBookOrder = (a: EbookAnnotation, b: EbookAnnotation) =>
  a.start[0] - b.start[0] || a.start[1] - b.start[1] || a.created_at_ms - b.created_at_ms || (a.id < b.id ? -1 : 1);

function newId(): string {
  // Missing on a page that isn't served over https.
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

async function inTime<T>(ask: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await ask(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

const samePlace = (a: EbookReading, b: EbookReading) => a.document === b.document && a.sentence === b.sentence && a.following === b.following;

type News = Pick<BookNotes, 'elsewhere' | 'gone' | 'problem'>;

/** One book of one account, shared by everything on the page that shows it. */
class NotesStore {
  readonly key: string;
  /** What is shown: in the book's order, and the same array until something in it changes. */
  shown: readonly EbookAnnotation[] = [];
  news: News = { elsewhere: null, gone: false, problem: null };
  /** The book itself, once it is open. */
  private content: EbookContent | null = null;
  private saved: Saved;
  /** What was in localStorage when `saved` was last compared with it. */
  private seen: string | null;
  /** localStorage is full or unavailable: it doesn't have all of `saved`. */
  private unwritten = false;
  /** Logged out. */
  private closed = false;
  private readonly listeners = new Set<() => void>();
  /** One thing at a time with the server, so that no answer is older than what is known already. */
  private last: Promise<unknown> = Promise.resolve();
  private loading: Promise<EbookReading | null> | null = null;
  private sending: Promise<void> | null = null;
  private loadedAt = 0;
  private pending: EbookReading | null = null;
  private readingTimer: ReturnType<typeof setTimeout> | undefined;
  /** The reading that is being sent as the page goes. */
  private flushing: EbookReading | null = null;
  /** When a place that follows the audio was sent. */
  private followedAt = -Infinity;

  constructor(readonly ebookId: number, readonly userId: number) {
    this.key = `${PREFIX}${userId}-${ebookId}`;
    this.seen = stored(this.key);
    this.saved = parse(this.seen) ?? NOTHING;
    this.show();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  getShown = () => this.shown;
  getNews = () => this.news;

  private tellNews(news: Partial<News>) {
    this.news = { ...this.news, ...news };
    this.listeners.forEach((listener) => listener());
  }

  get reading(): EbookReading | null {
    return newest(this.saved.reading, this.pending);
  }
  get hasUnsent(): boolean {
    return hasUnsent(this.saved) && !this.saved.gone;
  }
  /** The server was asked a moment ago. */
  get isFresh(): boolean {
    return Date.now() - this.loadedAt < STALE_MS;
  }

  private show() {
    const before = new Map(this.shown.map((a) => [a.id, a]));
    const next = this.saved.annotations
      .map((a) => {
        const old = before.get(a.id);
        return old && sameNote(old, a) ? old : a;
      })
      .sort(inBookOrder);
    if (next.length === this.shown.length && next.every((a, i) => a === this.shown[i])) return;
    this.shown = next;
    this.listeners.forEach((listener) => listener());
  }

  /** Take over what another tab has written to localStorage since. */
  private reread() {
    const value = stored(this.key);
    if (this.closed || value === this.seen) return;
    this.seen = value;
    // Logged out in another tab, which has taken it away: it isn't to come back.
    const theirs = value === null ? onlyUnsent(this.saved) : parse(value);
    if (theirs) this.saved = this.unwritten ? merge(theirs, this.saved, (id) => id in this.saved.told) : theirs;
  }

  refresh() {
    this.reread();
    this.show();
  }

  /** Change what is saved, here and in localStorage. */
  private update(change: (saved: Saved) => Saved) {
    this.reread();
    this.saved = change(this.saved);
    if (!this.closed) {
      try {
        const value = JSON.stringify(this.saved);
        localStorage.setItem(this.key, value);
        this.seen = value;
        this.unwritten = false;
      } catch {
        this.unwritten = true; // kept for as long as the page is open
      }
    }
    this.show();
  }

  /** It is open, as the book of this playlist. */
  open(content?: EbookContent, playlist?: number) {
    this.content = content ?? null;
    if (playlist !== undefined && this.saved.playlist !== playlist) this.update((saved) => ({ ...saved, playlist }));
  }

  private setGone(gone: boolean) {
    if (gone !== this.saved.gone) this.update((saved) => ({ ...saved, gone }));
    if (gone !== this.news.gone) this.tellNews({ gone });
  }

  private inTurn<T>(job: () => Promise<T>): Promise<T> {
    const result = this.last.then(job);
    this.last = result.catch(() => {});
    return result;
  }

  /** Get the server's. Resolves to where it says the reader is. */
  load(): Promise<EbookReading | null> {
    return (this.loading ??= this.inTurn(async () => {
      const since = Date.now();
      const { annotations, reading } = await inTime((signal) => getEbookNotes(this.ebookId, { signal })).catch((err: unknown) => {
        if (isGone(err)) this.setGone(true);
        throw err;
      });
      this.loadedAt = Date.now();
      this.setGone(false);
      const here = this.reading;
      this.update((saved) => {
        const merged = merge({ ...NOTHING, annotations, reading }, saved, (id) => saved.told[id] >= since);
        // An older answer can still be on its way to another tab.
        if (!this.unwritten) merged.told = Object.fromEntries(Object.entries(saved.told).filter(([, at]) => at > since - TIMEOUT_MS));
        return merged;
      });
      if (reading && !(here && (here.recorded_at_ms >= reading.recorded_at_ms || samePlace(here, reading)))) this.tellNews({ elsewhere: reading });
      this.carry();
      return reading;
    }).finally(() => (this.loading = null)));
  }

  /** Send what the server doesn't have, until it can't be reached. */
  send(): Promise<void> {
    return (this.sending ??= this.inTurn(async () => {
      this.sending = null; // what changes from here on may need another round
      if (this.saved.gone) return;
      let refused = false;
      try {
        for (let id = this.saved.deleted[0]; id && !this.closed; id = this.saved.deleted[0]) {
          await this.tell(() => inTime((signal) => deleteEbookAnnotation(this.ebookId, id, { signal })));
          this.update((saved) => ({ ...saved, deleted: without(saved.deleted, id), told: { ...saved.told, [id]: Date.now() } }));
        }
        const next = () => this.saved.annotations.find((a) => this.saved.unsent.includes(a.id));
        for (let sent = next(); sent && !this.closed; sent = next()) {
          const { id, updated_at_ms } = sent;
          const refuse = ({ message }: ApiError) => this.tellNews({ problem: { text: `Not saved: ${message}` } });
          const answer = await this.tell(() => inTime((signal) => putEbookAnnotation(this.ebookId, sent!, { signal })), refuse);
          refused ||= !answer;
          this.update((saved) => {
            const mine = saved.annotations.find((a) => a.id === id);
            // Changed again meanwhile: that is still to be sent.
            if (mine && mine.updated_at_ms !== updated_at_ms) return saved;
            return {
              ...saved,
              // Another device's change can be newer.
              annotations: mine && answer?.annotation ? saved.annotations.map((a) => (a === mine ? answer.annotation : a)) : saved.annotations,
              unsent: without(saved.unsent, id),
              told: answer ? { ...saved.told, [id]: Date.now() } : saved.told,
            };
          });
        }
        if (this.saved.readingUnsent && !this.closed) await this.sendReading();
      } catch (err) {
        // It keeps what is unsent, for the book that replaces this one.
        if (isGone(err)) this.setGone(true);
        // Offline or logged out; else it is worth knowing.
        else if (err instanceof ApiError && err.status !== 401) console.error('Failed to save notes', err);
      }
      // What the server didn't take shouldn't look as if it were saved.
      if (refused) this.load().catch(() => {});
    }));
  }

  /** null when the server will never accept it. */
  private async tell<T>(ask: () => Promise<T>, onRefused?: (err: ApiError) => void): Promise<T | null> {
    try {
      return await ask();
    } catch (err) {
      if (!(err instanceof ApiError) || !REFUSED.includes(err.status)) throw err;
      console.error('A note was not saved', err);
      onRefused?.(err);
      return null;
    }
  }

  private async sendReading(keepalive = false) {
    const { reading } = this.saved;
    if (!reading) return;
    this.followedAt = reading.following ? Date.now() : -Infinity;
    const answer = await this.tell(() =>
      keepalive ? putEbookReading(this.ebookId, reading, { keepalive }) : inTime((signal) => putEbookReading(this.ebookId, reading, { signal })),
    );
    this.update((saved) => {
      if (saved.reading && saved.reading.recorded_at_ms > reading.recorded_at_ms) return saved;
      // With the server's time: this device's clock can be ahead.
      return { ...saved, reading: answer?.reading ?? saved.reading, readingUnsent: false };
    });
  }

  private edit(id: string, change: (annotation: EbookAnnotation) => EbookAnnotation | null) {
    this.update((saved) => {
      const annotation = saved.annotations.find((a) => a.id === id);
      if (!annotation) return saved;
      const changed = change(annotation);
      return changed
        ? { ...saved, annotations: saved.annotations.map((a) => (a === annotation ? changed : a)), unsent: [...without(saved.unsent, id), id] }
        : {
            ...saved,
            annotations: saved.annotations.filter((a) => a !== annotation),
            unsent: without(saved.unsent, id),
            deleted: [...without(saved.deleted, id), id],
          };
    });
    void this.send();
  }

  private add(annotation: Pick<EbookAnnotation, 'kind' | 'start' | 'end' | 'color' | 'note' | 'text'>): EbookAnnotation {
    const now = Date.now();
    const text = annotation.text.slice(0, MAX_NOTE_CHARS);
    const added = { id: newId(), ...annotation, text, created_at_ms: now, updated_at_ms: now };
    this.update((saved) => ({ ...saved, annotations: [...saved.annotations, added], unsent: [...saved.unsent, added.id] }));
    void this.send();
    return added;
  }

  addHighlight: BookNotes['addHighlight'] = (start, end, text, color, note = '') => this.add({ kind: 'highlight', start, end, color, note, text });
  addBookmark: BookNotes['addBookmark'] = (at, text) => this.add({ kind: 'bookmark', start: at, end: at, color: 'yellow', note: '', text });

  change: BookNotes['change'] = (id, changes) => {
    const old = this.shown.find((a) => a.id === id);
    if (!old || ((changes.color ?? old.color) === old.color && (changes.note ?? old.note) === old.note)) return;
    // Later than the change before it, whatever the clock says.
    this.edit(id, (a) => ({ ...a, ...changes, updated_at_ms: Math.max(Date.now(), a.updated_at_ms + 1) }));
  };
  remove: BookNotes['remove'] = (id) => this.edit(id, () => null);

  setReading: BookNotes['setReading'] = ({ document, sentence, following }) => {
    const now = this.reading;
    if (this.closed || (now?.document === document && now.sentence === sentence && now.following === following)) return;
    this.pending = { document, sentence, following, recorded_at_ms: Math.max(Date.now(), (now?.recorded_at_ms ?? 0) + 1) };
    if (!following || !now?.following) {
      // Not to wait for long because the one before could.
      clearTimeout(this.readingTimer);
      this.readingTimer = undefined;
    }
    const wait = following ? Math.max(READING_DELAY_MS, this.followedAt + FOLLOWING_DELAY_MS - Date.now()) : READING_DELAY_MS;
    this.readingTimer ??= setTimeout(() => {
      this.keepReading();
      void this.send();
    }, wait);
  };

  /** Write down where the reader is, to be sent. */
  private keepReading() {
    clearTimeout(this.readingTimer);
    this.readingTimer = undefined;
    const { pending } = this;
    this.pending = null;
    if (pending) this.update((saved) => (newest(saved.reading, pending) === pending ? { ...saved, reading: pending, readingUnsent: true } : saved));
  }

  /** The page may be gone in a moment: say now where the reader is. */
  flushReading() {
    if (this.closed) return;
    this.keepReading();
    // Only the newest counts, so it doesn't have to wait its turn.
    const { reading, readingUnsent } = this.saved;
    if (!readingUnsent || this.saved.gone || this.flushing?.recorded_at_ms === reading?.recorded_at_ms) return;
    this.flushing = reading;
    this.sendReading(true)
      .catch(() => {})
      .finally(() => (this.flushing = null));
  }

  /**
   * What was marked in the book this one replaced, and never got to the server.
   * Call it once the server's are here: it has moved those it had.
   */
  private carry() {
    const { content } = this;
    const { playlist } = this.saved;
    if (!content || playlist === null || this.closed) return;
    let find: FindText | undefined;
    let lost = 0;
    for (const key of savedKeys()) {
      const [user, book] = idsOf(key);
      // Ids only go up.
      if (user !== this.userId || !book || book >= this.ebookId || parse(stored(key))?.playlist !== playlist) continue;
      const { annotations, unsent, deleted } = storeOf(book, user).leave();
      const mine = new Map(this.saved.annotations.map((a) => [a.id, a]));
      for (const id of deleted) if (mine.has(id)) this.edit(id, () => null);
      for (const old of annotations) {
        if (!unsent.includes(old.id)) continue;
        const { color, note, updated_at_ms } = old;
        const moved = mine.get(old.id);
        if (moved) {
          if (updated_at_ms > moved.updated_at_ms) this.edit(old.id, (a) => ({ ...a, color, note, updated_at_ms }));
          continue;
        }
        find ??= textFinder(content);
        const place = find(old.text, old.start[0]);
        if (!place) lost++;
        else {
          const added = { ...old, start: place.start, end: old.kind === 'bookmark' ? place.start : place.end };
          this.update((saved) => ({ ...saved, annotations: [...saved.annotations, added], unsent: [...saved.unsent, added.id] }));
        }
      }
    }
    if (this.hasUnsent) void this.send();
    if (lost) this.tellNews({ problem: { text: `The EPUB was replaced, and ${lost === 1 ? 'a note' : `${lost} notes`} couldn't be kept: the text isn't in the new one.` } });
  }

  /** Another book has taken the place of this one, and takes over what is in it. */
  private leave(): Saved {
    this.refresh();
    const { saved } = this;
    clearTimeout(this.readingTimer);
    this.closed = true;
    stores.delete(this.key);
    try {
      localStorage.removeItem(this.key);
    } catch {
      /* no storage */
    }
    return saved;
  }

  /** The app is in front of the reader again, or back online. */
  onReturn() {
    if (this.closed) return;
    if (!this.isFresh) void this.load().catch(() => {});
    if (this.hasUnsent) void this.send();
  }

  close() {
    this.keepReading();
    this.closed = true;
  }
}

const stores = new Map<string, NotesStore>();

function storeOf(ebookId: number, userId: number): NotesStore {
  const key = `${PREFIX}${userId}-${ebookId}`;
  let store = stores.get(key);
  if (!store) stores.set(key, (store = new NotesStore(ebookId, userId)));
  return store;
}

/** The names of all copies on this device. */
function savedKeys(): string[] {
  try {
    return Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((key) => key?.startsWith(PREFIX));
  } catch {
    return [];
  }
}

/** The account and the book a copy is of. */
const idsOf = (key: string) => key.slice(PREFIX.length).split('-').map(Number);

/** What was changed offline in books that weren't opened since. */
function sendOthers(userId: number, except: NotesStore) {
  for (const key of savedKeys()) {
    const [user, book] = idsOf(key);
    const saved = key !== except.key && user === userId ? parse(stored(key)) : null;
    if (book && saved && hasUnsent(saved) && !saved.gone) void storeOf(book, userId).send();
  }
}

/** `content` and `playlistId` are for taking over notes from the book it replaced. */
export function useBookNotes(ebookId: number, userId: number, content?: EbookContent, playlistId?: number): BookNotes {
  const store = useMemo(() => storeOf(ebookId, userId), [ebookId, userId]);
  const annotations = useSyncExternalStore(store.subscribe, store.getShown);
  const { elsewhere, gone, problem } = useSyncExternalStore(store.subscribe, store.getNews);
  const [opened, setOpened] = useState<{ store: NotesStore; reading: EbookReading | null } | null>(null);

  useEffect(() => store.open(content, playlistId), [store, content, playlistId]);
  useEffect(() => {
    let decided = false;
    store.refresh();
    const here = store.reading;
    const decide = (theirs: EbookReading | null) => {
      if (decided) return;
      decided = true;
      clearTimeout(timer);
      setOpened((known) => (known?.store === store ? known : { store, reading: newest(here, theirs) }));
    };
    const timer = setTimeout(() => decide(null), store.isFresh ? 0 : OPENING_MS);
    store.load().then(decide, (err: unknown) => {
      if (err instanceof ApiError) console.error('Failed to load notes', err);
      decide(null);
    });
    if (store.hasUnsent) void store.send();
    sendOthers(store.userId, store);

    const onVisible = () => (document.visibilityState === 'visible' ? store.onReturn() : store.flushReading());
    const onOnline = () => store.onReturn();
    const onHide = () => store.flushReading();
    const onStorage = (e: StorageEvent) => e.key === store.key && store.refresh();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    window.addEventListener('pagehide', onHide);
    window.addEventListener('storage', onStorage);
    const retry = setInterval(() => {
      if (store.hasUnsent && document.visibilityState === 'visible') void store.send();
    }, RETRY_MS);
    return () => {
      decided = true;
      clearTimeout(timer);
      clearInterval(retry);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('storage', onStorage);
      store.flushReading();
    };
  }, [store]);

  const known = opened?.store === store ? opened.reading : undefined;
  const later = known !== undefined && elsewhere && elsewhere.recorded_at_ms > (known?.recorded_at_ms ?? 0) ? elsewhere : null;
  return useMemo(() => {
    const { addHighlight, addBookmark, change, remove, setReading } = store;
    return { annotations, opened: known, elsewhere: later, gone, problem, addHighlight, addBookmark, change, remove, setReading };
  }, [store, annotations, known, later, gone, problem]);
}

/** For the next reader on this device: keep only what the server doesn't have. */
export function forgetBookNotes(): void {
  stores.forEach((store) => store.close());
  stores.clear();
  for (const key of savedKeys()) {
    const saved = parse(stored(key));
    try {
      if (saved && hasUnsent(saved)) localStorage.setItem(key, JSON.stringify(onlyUnsent(saved)));
      else localStorage.removeItem(key);
    } catch {
      /* no storage */
    }
  }
}

/** So that what is in the book isn't taken for formatting. */
const markdown = (text: string) => text.replace(/[\\`*_[\]<>]/g, '\\$&').replace(/^(\s*\d*)(#+|[+.-])(?=\s)/gm, '$1\\$2');
const quoted = (text: string) => markdown(text).replace(/^/gm, '> ');

/** The notes as text to save (Markdown): by chapter, with where each is. */
export function notesAsText(title: string, author: string, annotations: readonly EbookAnnotation[], describe: (sentence: number) => { chapter: string; location: number }): string {
  const parts = [`# ${markdown(title)}`];
  if (author) parts.push(markdown(author));
  let current = '';
  for (const { kind, start, color, note, text } of annotations) {
    const { chapter, location } = describe(start[0]);
    if (chapter && chapter !== current) parts.push(`## ${markdown(chapter)}`);
    current = chapter;
    const what = kind === 'bookmark' ? 'Bookmark' : `${color[0].toUpperCase()}${color.slice(1)} highlight`;
    parts.push(`**${what}** · Location ${location}`);
    if (text) parts.push(quoted(text));
    if (note) parts.push(markdown(note));
  }
  return `${parts.join('\n\n')}\n`;
}
