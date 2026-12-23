import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import * as endpoints from '../api/endpoints';
import type { EbookAnnotation, EbookContent, EbookNotes, EbookReading } from '../api/types';
import { FOLLOWING_DELAY_MS, forgetBookNotes, notesAsText, OPENING_MS, READING_DELAY_MS, RETRY_MS, useBookNotes } from './notes';

vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  getEbookNotes: vi.fn(),
  putEbookAnnotation: vi.fn(),
  deleteEbookAnnotation: vi.fn(),
  putEbookReading: vi.fn(),
}));
const api = vi.mocked(endpoints);

const KEY = 'll-notes-1-7';
const NOW = 1_800_000_000_000;
const note = (id: string, sentence: number, changes: Partial<EbookAnnotation> = {}): EbookAnnotation => ({
  id, kind: 'highlight', start: [sentence, 0], end: [sentence, 5], color: 'yellow', note: '', text: id, created_at_ms: NOW - 1000, updated_at_ms: NOW - 1000, ...changes,
});
const at = (sentence: number, recorded_at_ms: number, following = false): EbookReading => ({ document: 0, sentence, following, recorded_at_ms });
const offline = () => Promise.reject(new TypeError('Failed to fetch'));
const saved = (key = KEY) => JSON.parse(localStorage.getItem(key) ?? 'null');
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

/** What the server has. */
let server: EbookNotes;
const online = () => {
  api.getEbookNotes.mockImplementation(async () => structuredClone(server));
  api.putEbookAnnotation.mockImplementation(async (_book, annotation) => {
    server.annotations = [...server.annotations.filter((a) => a.id !== annotation.id), annotation];
    return { annotation: structuredClone(annotation) };
  });
  api.deleteEbookAnnotation.mockImplementation(async (_book, id) => {
    server.annotations = server.annotations.filter((a) => a.id !== id);
    return { status: 'success' };
  });
  api.putEbookReading.mockImplementation(async (_book, reading) => {
    server.reading = reading;
    return { reading };
  });
};
const cut = () => [api.getEbookNotes, api.putEbookAnnotation, api.deleteEbookAnnotation, api.putEbookReading].forEach((f) => f.mockImplementation(offline as never));

const open = (user = 1, book = 7) => renderHook(() => useBookNotes(book, user));
const ids = (view: ReturnType<typeof open>) => view.result.current.annotations.map((a) => a.id);
const hide = (state: 'hidden' | 'visible') => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  localStorage.clear();
  server = { annotations: [], reading: null };
  online();
});
afterEach(async () => {
  cleanup();
  await vi.advanceTimersByTimeAsync(0);
  forgetBookNotes();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('annotations', () => {
  it("shows this device's at once, then the server's, in the book's order", async () => {
    localStorage.setItem(KEY, JSON.stringify({ annotations: [note('old', 3)] }));
    server.annotations = [note('b', 9), note('a', 2)];
    const view = open();
    expect(ids(view)).toEqual(['old']);
    await settle();
    expect(ids(view)).toEqual(['a', 'b']);
    expect(saved().annotations).toHaveLength(2);
  });

  it('adds, changes and removes at once, and sends it', async () => {
    const view = open();
    await settle();
    const { addHighlight, addBookmark, change, remove } = view.result.current;
    let added!: EbookAnnotation;
    act(() => {
      added = addHighlight([4, 2], [5, 1], 'some text', 'blue', 'why');
      addBookmark([1, 0], 'The page');
    });
    expect(added).toMatchObject({ kind: 'highlight', start: [4, 2], end: [5, 1], color: 'blue', note: 'why', text: 'some text', created_at_ms: NOW });
    expect(added.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(view.result.current.annotations.map((a) => a.kind)).toEqual(['bookmark', 'highlight']);
    expect(view.result.current.annotations[0]).toMatchObject({ start: [1, 0], end: [1, 0], text: 'The page' });
    expect(saved().unsent).toHaveLength(2);
    await settle();
    expect(server.annotations).toHaveLength(2);
    expect(saved().unsent).toEqual([]);

    act(() => change(added.id, { note: 'because' }));
    expect(view.result.current.annotations[1]).toMatchObject({ note: 'because', color: 'blue' });
    // Newer than before, though the clock says the same.
    expect(view.result.current.annotations[1].updated_at_ms).toBeGreaterThan(NOW);
    await settle();
    expect(server.annotations.find((a) => a.id === added.id)?.note).toBe('because');

    act(() => remove(added.id));
    expect(view.result.current.annotations).toHaveLength(1);
    await settle();
    expect(server.annotations).toHaveLength(1);
    expect(saved().deleted).toEqual([]);
  });

  it('makes ids without crypto.randomUUID', async () => {
    vi.stubGlobal('crypto', { getRandomValues: <T extends Uint8Array>(bytes: T) => bytes.fill(255) });
    const view = open();
    let id = '';
    act(() => void (id = view.result.current.addBookmark([0, 0], '').id));
    vi.unstubAllGlobals();
    expect(id).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
  });

  it('keeps what could not be sent, and sends it later', async () => {
    server.annotations = [note('a', 1), note('b', 2)];
    const view = open();
    await settle();
    cut();
    act(() => {
      view.result.current.addBookmark([5, 0], 'new');
      view.result.current.change('a', { color: 'pink' });
      view.result.current.remove('b');
    });
    await settle();
    expect(saved()).toMatchObject({ deleted: ['b'] });
    expect(saved().unsent).toHaveLength(2);
    expect(server.annotations.map((a) => a.color)).toEqual(['yellow', 'yellow']);
    online();
    await settle(RETRY_MS);
    expect(server.annotations.map((a) => [a.text, a.color]).sort()).toEqual([['a', 'pink'], ['new', 'yellow']]);
    expect(saved()).toMatchObject({ unsent: [], deleted: [] });
    const calls = api.putEbookAnnotation.mock.calls.length;
    await settle(5 * RETRY_MS);
    expect(api.putEbookAnnotation).toHaveBeenCalledTimes(calls);
  });

  it('sends it as soon as there is a connection, or the app is in front again', async () => {
    const view = open();
    await settle();
    cut();
    act(() => void view.result.current.addBookmark([5, 0], 'one'));
    await settle();
    online();
    act(() => void window.dispatchEvent(new Event('online')));
    await settle();
    expect(server.annotations).toHaveLength(1);
    cut();
    act(() => void view.result.current.addBookmark([6, 0], 'two'));
    await settle();
    online();
    hide('visible');
    await settle();
    expect(server.annotations).toHaveLength(2);
  });

  it('has unsent changes win over the server when they are newer', async () => {
    const mine = note('a', 1, { note: 'mine', updated_at_ms: NOW - 10 });
    const older = note('b', 2, { note: 'mine', updated_at_ms: NOW - 5000 });
    localStorage.setItem(KEY, JSON.stringify({ annotations: [mine, older, note('new', 4), note('gone', 5)], unsent: ['a', 'b', 'new'], deleted: ['c'] }));
    server.annotations = [note('a', 1), note('b', 2, { note: 'theirs' }), note('c', 3)];
    const view = open();
    await settle();
    expect(view.result.current.annotations.map((a) => [a.id, a.note])).toEqual([['a', 'mine'], ['b', 'theirs'], ['new', '']]);
    expect(server.annotations.map((a) => a.id).sort()).toEqual(['a', 'b', 'new']);
    expect(server.annotations.find((a) => a.id === 'a')?.note).toBe('mine');
  });

  it("takes the server's answer when another device changed it later", async () => {
    server.annotations = [note('a', 1)];
    const view = open();
    await settle();
    const theirs = note('a', 1, { note: 'theirs', updated_at_ms: NOW + 9000 });
    api.putEbookAnnotation.mockResolvedValue({ annotation: theirs });
    act(() => view.result.current.change('a', { note: 'mine' }));
    await settle();
    expect(view.result.current.annotations).toEqual([theirs]);
    expect(saved().unsent).toEqual([]);
  });

  it('sends a change made while the one before it was on its way', async () => {
    server.annotations = [note('a', 1)];
    const view = open();
    await settle();
    let answer!: () => void;
    api.putEbookAnnotation.mockImplementationOnce((_book, annotation) => new Promise((resolve) => (answer = () => resolve({ annotation }))));
    act(() => view.result.current.change('a', { note: 'one' }));
    await settle();
    act(() => view.result.current.change('a', { note: 'two' }));
    answer();
    await settle();
    expect(view.result.current.annotations[0].note).toBe('two');
    expect(server.annotations[0].note).toBe('two');
  });

  it('drops what the server refuses', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    server.annotations = [note('a', 1)];
    const view = open();
    await settle();
    api.putEbookAnnotation.mockRejectedValue(new ApiError(400, 'Too many'));
    act(() => {
      view.result.current.addBookmark([5, 0], 'one too many');
      view.result.current.change('a', { note: 'no' });
    });
    await settle();
    expect(view.result.current.annotations).toEqual([note('a', 1)]);
    expect(saved().unsent).toEqual([]);
    expect(error).toHaveBeenCalled();
    expect(view.result.current.problem?.text).toBe('Not saved: Too many');
  });

  it.each([401, 500, 503])('keeps what the server answers %i to', async (status) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const view = open();
    await settle();
    api.putEbookAnnotation.mockRejectedValue(new ApiError(status, 'No'));
    act(() => void view.result.current.addBookmark([5, 0], 'x'));
    await settle();
    expect(saved().unsent).toHaveLength(1);
    expect(view.result.current.annotations).toHaveLength(1);
  });

  it('takes along what a replaced book still had', async () => {
    const content: EbookContent = {
      id: 8, styles: [], fonts: [], files: 0,
      documents: [{ html: '<x-s data-s="0">New.</x-s><x-s data-s="1">The \u201clamp\u201d is lit.</x-s>', root: {}, body: {}, styles: [], first: 0, count: 2 }],
    };
    const openBook = (id: number) => renderHook(() => useBookNotes(id, 1, content, 3));
    server.annotations = [note('both', 0), note('removed', 0)];
    const view = openBook(7);
    await settle();
    cut();
    const { addHighlight, change, remove } = view.result.current;
    act(() => {
      addHighlight([0, 4], [0, 10], '"lamp"', 'pink', 'mine');
      addHighlight([0, 0], [0, 4], 'Not in it', 'pink');
      change('both', { note: 'later' });
      remove('removed');
    });
    await settle();
    // Its place is taken by another file, to which the server has moved its notes.
    server.annotations = [note('both', 1), note('removed', 1)];
    online();
    const working = api.putEbookAnnotation.getMockImplementation()!;
    const notFound = (book: number) => {
      if (book === 7) throw new ApiError(404, 'Not found');
    };
    api.getEbookNotes.mockImplementation(async (book) => (notFound(book), structuredClone(server)));
    api.putEbookAnnotation.mockImplementation(async (book, a) => (notFound(book), working(book, a)));
    api.deleteEbookAnnotation.mockImplementation(async (book, id) => {
      notFound(book);
      server.annotations = server.annotations.filter((a) => a.id !== id);
      return { status: 'success' };
    });
    expect(view.result.current.gone).toBe(false);
    await settle(RETRY_MS);
    expect(view.result.current.gone).toBe(true);
    expect(saved()).toMatchObject({ gone: true, playlist: 3, deleted: ['removed'] });
    expect(saved().unsent).toHaveLength(3);
    // It doesn't keep asking.
    api.putEbookAnnotation.mockClear();
    await settle(3 * RETRY_MS);
    expect(api.putEbookAnnotation).not.toHaveBeenCalled();
    view.unmount();

    const next = openBook(8);
    await settle();
    const all = next.result.current.annotations;
    expect(all).toHaveLength(2);
    expect(all.find((a) => a.id === 'both')).toMatchObject({ start: [1, 0], note: 'later' });
    expect(all.find((a) => a.note === 'mine')).toMatchObject({ start: [1, 4], end: [1, 10], color: 'pink' });
    expect(next.result.current.problem?.text).toMatch(/a note couldn't be kept/);
    expect(server.annotations).toHaveLength(2);
    expect(saved('ll-notes-1-8').unsent).toEqual([]);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('writes nothing back after another tab has logged out', async () => {
    server.annotations = [note('a', 1)];
    const view = open();
    await settle();
    localStorage.removeItem(KEY);
    cut();
    act(() => void view.result.current.addBookmark([5, 0], 'x'));
    expect(saved().annotations.map((a: EbookAnnotation) => a.text)).toEqual(['x']);
  });

  it('sends what was changed offline in another book', async () => {
    localStorage.setItem('ll-notes-1-8', JSON.stringify({ annotations: [note('x', 1)], unsent: ['x'] }));
    localStorage.setItem('ll-notes-2-9', JSON.stringify({ annotations: [note('y', 1)], unsent: ['y'] }));
    open();
    await settle();
    expect(api.putEbookAnnotation.mock.calls.map(([book, a]) => [book, a.id])).toEqual([[8, 'x']]);
  });

  it('is the same for two components', async () => {
    const [one, two] = [open(), open()];
    await settle();
    expect(api.getEbookNotes).toHaveBeenCalledTimes(1);
    act(() => void one.result.current.addBookmark([1, 0], 'one'));
    act(() => void two.result.current.addBookmark([2, 0], 'two'));
    expect(one.result.current.annotations).toHaveLength(2);
    expect(one.result.current.annotations).toBe(two.result.current.annotations);
  });

  it('keeps what another tab changed', async () => {
    const view = open();
    await settle();
    cut();
    // Written before its event gets here.
    const theirs = { ...saved(), annotations: [note('tab', 3)], unsent: ['tab'] };
    localStorage.setItem(KEY, JSON.stringify(theirs));
    act(() => void view.result.current.addBookmark([1, 0], 'mine'));
    expect(ids(view)).toContain('tab');
    expect(saved().unsent).toHaveLength(2);
    localStorage.setItem(KEY, JSON.stringify({ ...saved(), annotations: [note('later', 9)], unsent: [] }));
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: KEY })));
    expect(ids(view)).toEqual(['later']);
  });

  it('works in memory when nothing can be stored', async () => {
    server.annotations = [note('a', 1)];
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full');
    });
    // What was stored before it was full is old by now.
    localStorage.clear();
    const stale = JSON.stringify({ annotations: [note('a', 1), note('b', 2)], unsent: ['a', 'b'], deleted: [] });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation((key) => (key === KEY ? stale : null));
    const view = open();
    await settle();
    expect(api.putEbookAnnotation).toHaveBeenCalledTimes(1); // the server has the other one
    act(() => {
      view.result.current.addBookmark([5, 0], 'new');
      view.result.current.change('a', { note: 'x' });
      view.result.current.remove('b');
    });
    await settle();
    expect(view.result.current.annotations.map((a) => a.text)).toEqual(['a', 'new']);
    expect(server.annotations.map((a) => a.text).sort()).toEqual(['a', 'new']);
  });

  it('only changes when its contents do', async () => {
    server.annotations = [note('a', 1)];
    const view = open();
    await settle();
    const before = view.result.current;
    act(() => {
      before.change('a', { note: '' });
      before.setReading({ document: 0, sentence: 4, following: false });
    });
    hide('hidden');
    await settle(120_000);
    hide('visible');
    await settle();
    expect(api.getEbookNotes).toHaveBeenCalledTimes(2); // after so long
    view.rerender();
    expect(view.result.current).toBe(before);
    act(() => before.change('a', { note: 'x' }));
    expect(view.result.current).not.toBe(before);
    expect(view.result.current.change).toBe(before.change);
  });
});

describe('the place in the book', () => {
  const here = (recorded_at_ms: number) => localStorage.setItem(KEY, JSON.stringify({ annotations: [], reading: at(5, recorded_at_ms) }));

  it('opens where the newest device was', async () => {
    here(NOW - 100);
    server.reading = at(8, NOW - 50);
    const view = open();
    expect(view.result.current.opened).toBeUndefined();
    await settle();
    expect(view.result.current.opened).toEqual(at(8, NOW - 50));
    // Does not move with the reader.
    act(() => view.result.current.setReading({ document: 0, sentence: 9, following: false }));
    await settle(READING_DELAY_MS);
    expect(view.result.current.opened?.sentence).toBe(8);
    view.unmount();
    here(NOW + 9999);
    const again = open();
    await settle();
    expect(again.result.current.opened?.sentence).toBe(5);
  });

  it('hears of a newer one elsewhere when the reader comes back', async () => {
    server.reading = at(5, NOW - 1000);
    const view = open();
    await settle();
    expect(view.result.current.elsewhere).toBeNull();
    server.reading = at(9, NOW + 60_000);
    await settle(120_000);
    hide('hidden');
    hide('visible');
    await settle();
    expect(view.result.current.elsewhere).toEqual(at(9, NOW + 60_000));
    // Not what is older than where they are here.
    act(() => view.result.current.setReading({ document: 0, sentence: 20, following: false }));
    const { elsewhere } = view.result.current;
    server.reading = at(11, NOW + 60_001);
    api.putEbookReading.mockImplementation(offline as never);
    await settle(120_000);
    hide('visible');
    await settle();
    expect(view.result.current.elsewhere).toBe(elsewhere);
  });

  it('is null when it was never opened', async () => {
    const view = open();
    await settle();
    expect(view.result.current.opened).toBeNull();
  });

  it("is this device's when the server fails or is slow", async () => {
    here(NOW - 100);
    cut();
    const view = open();
    await settle();
    expect(view.result.current.opened?.sentence).toBe(5);
    view.unmount();
    let answer!: (notes: EbookNotes) => void;
    api.getEbookNotes.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const slow = open();
    await settle(OPENING_MS - 1);
    expect(slow.result.current.opened).toBeUndefined();
    await settle(1);
    expect(slow.result.current.opened?.sentence).toBe(5);
    answer({ annotations: [note('a', 1)], reading: at(8, NOW) });
    await settle();
    expect(slow.result.current.opened?.sentence).toBe(5);
    expect(ids(slow)).toEqual(['a']);
  });

  it('is sent a moment after the last change', async () => {
    const { result } = open();
    await settle();
    for (const sentence of [1, 2, 3]) {
      act(() => result.current.setReading({ document: 0, sentence, following: false }));
      await settle(READING_DELAY_MS - 1);
    }
    expect(api.putEbookReading).not.toHaveBeenCalled();
    await settle(1);
    expect(api.putEbookReading).toHaveBeenCalledTimes(1);
    expect(server.reading).toMatchObject({ sentence: 3, following: false });
    act(() => result.current.setReading({ document: 0, sentence: 3, following: false }));
    await settle(READING_DELAY_MS);
    expect(api.putEbookReading).toHaveBeenCalledTimes(1);
  });

  it('is sent less often while it follows the audio', async () => {
    const { result } = open();
    await settle();
    for (let sentence = 0; sentence < 20; sentence++) {
      act(() => result.current.setReading({ document: 0, sentence, following: true }));
      await settle(3000);
    }
    expect(api.putEbookReading.mock.calls.length).toBeLessThanOrEqual(1 + 60_000 / FOLLOWING_DELAY_MS);
    expect(api.putEbookReading.mock.calls.length).toBeGreaterThan(1);
  });

  it('is sent at once when the page goes', async () => {
    const view = open();
    await settle();
    act(() => view.result.current.setReading({ document: 0, sentence: 3, following: false }));
    hide('hidden');
    window.dispatchEvent(new Event('pagehide'));
    expect(api.putEbookReading).toHaveBeenCalledTimes(1);
    expect(api.putEbookReading).toHaveBeenCalledWith(7, expect.objectContaining({ sentence: 3 }), { keepalive: true });
    await settle();
    act(() => view.result.current.setReading({ document: 0, sentence: 4, following: false }));
    view.unmount();
    expect(api.putEbookReading).toHaveBeenCalledTimes(2);
    await settle();
    expect(saved()).toMatchObject({ reading: { sentence: 4 }, readingUnsent: false });
  });

  it("goes by the server's time, as this device's clock can be ahead", async () => {
    api.putEbookReading.mockImplementation(async (_book, reading) => ({ reading: { ...reading, recorded_at_ms: NOW - 3_600_000 } }));
    const view = open();
    await settle();
    act(() => view.result.current.setReading({ document: 0, sentence: 3, following: false }));
    view.unmount();
    await settle();
    server.reading = at(8, NOW - 60_000); // an hour later on another device
    await settle(70_000);
    const again = open();
    await settle();
    expect(again.result.current.opened?.sentence).toBe(8);
  });

  it('is kept while offline', async () => {
    const view = open();
    await settle();
    cut();
    act(() => view.result.current.setReading({ document: 0, sentence: 3, following: false }));
    await settle(READING_DELAY_MS);
    expect(saved()).toMatchObject({ reading: { sentence: 3 }, readingUnsent: true });
    online();
    await settle(RETRY_MS);
    expect(server.reading?.sentence).toBe(3);
    expect(saved().readingUnsent).toBe(false);
  });
});

describe('forgetBookNotes', () => {
  it('leaves only what the server does not have', async () => {
    server.annotations = [note('a', 1)];
    const view = open();
    await settle();
    cut();
    act(() => void view.result.current.addBookmark([5, 0], 'unsent'));
    localStorage.setItem('ll-notes-1-8', JSON.stringify({ annotations: [note('x', 1)] }));
    localStorage.setItem('ll-other', '1');
    await settle();
    forgetBookNotes();
    expect(saved().annotations.map((a: EbookAnnotation) => a.text)).toEqual(['unsent']);
    expect(saved('ll-notes-1-8')).toBeNull();
    expect(localStorage.getItem('ll-other')).toBe('1');
    // Still on the page for a moment: it must not write or send anymore.
    online();
    const before = localStorage.getItem(KEY);
    act(() => view.result.current.setReading({ document: 0, sentence: 3, following: false }));
    view.unmount();
    await settle(RETRY_MS);
    expect(localStorage.getItem(KEY)).toBe(before);
    expect(api.putEbookReading).not.toHaveBeenCalled();
    // The next time this reader logs in it is sent.
    const again = open();
    await settle();
    expect(again.result.current.annotations.map((a) => a.text)).toEqual(['a', 'unsent']);
    expect(server.annotations).toHaveLength(2);
  });
});

describe('notesAsText', () => {
  it('lists the notes by chapter', () => {
    const list = [
      note('1', 0, { kind: 'bookmark', text: 'Once upon' }),
      note('2', 1, { text: 'A *star*', note: 'Look\n# up', color: 'blue' }),
      note('3', 9, { text: 'Rain' }),
    ];
    const text = notesAsText('Rain_', 'A. Writer', list, (n) => ({ chapter: n < 5 ? 'One' : '2. Two', location: n + 1 }));
    expect(text).toBe(
      ['# Rain\\_', 'A. Writer', '## One', '**Bookmark** · Location 1', '> Once upon', '**Blue highlight** · Location 2', '> A \\*star\\*', 'Look\n\\# up',
        '## 2\\. Two', '**Yellow highlight** · Location 10', '> Rain'].join('\n\n') + '\n',
    );
  });
});
