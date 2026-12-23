import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as endpoints from '../api/endpoints';
import type { EbookContent, EbookDocument, EbookSync, TranscriptSegment } from '../api/types';
import FocusPlayerPage from '../pages/FocusPlayerPage';
import { forgetPlayerText, loadBook, loadTranscript } from './playerText';
import { pagesOf, sentenceAt, sentencePlaces } from './readalong';

const mocks = vi.hoisted(() => ({ player: {} as Record<string, unknown>, time: { position: 0, duration: 100 } }));
vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  getEbookContent: vi.fn(),
  getEbookSync: vi.fn(),
  getTrackEbookSync: vi.fn(),
  getTranscriptSegments: vi.fn(),
}));
vi.mock('./context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./context')>()),
  usePlayer: () => mocks.player,
  usePlayerTime: () => mocks.time,
  useSleepTimerControls: () => ({ sleepTimer: null }),
}));
vi.mock('./Controls', () => ({
  RemoteDeviceNote: () => null, SeekBar: () => null, SpeedSelect: () => null, Transport: () => null, useSleepActive: () => false,
}));
vi.mock('./Queue', () => ({ QueueList: () => <p>the queue</p> }));
vi.mock('../components/AppModals', () => ({ useAppModals: () => ({}) }));
vi.mock('../components/AppBackground', () => ({ default: () => null }));
vi.mock('../offline/OfflineBanner', () => ({ OfflineNotice: () => null, default: () => null }));

const page = (first: number, count: number, html: string): EbookDocument => ({ html, root: { lang: 'en' }, body: { class: 'b' }, styles: [0], first, count });
const text = (n: number, s: string) => `<x-s data-s="${n}">${s}</x-s>`;
const documents = [
  page(0, 1, `<p>${text(0, 'Copyright.')}</p>`),
  page(1, 0, '<img data-file="4" alt="Map">'),
  page(1, 2, `<h1>${text(1, 'One')}</h1><p>${text(2, 'It was ')}<i>${text(2, 'late')}</i>${text(2, '.')}</p>`),
  page(3, 2, `<p>${text(3, 'Rain fell.')} ${text(4, 'It stopped.')}</p>`),
];
let bookId = 100;
const sync = (changes: Partial<EbookSync> = {}): EbookSync => ({
  id: bookId,
  tracks: [{ track_id: 10, cues: [[1, 2], [2, 4], [3, 8]] }, { track_id: 11, cues: [[4, 1]] }],
  waiting: [],
  ...changes,
});
const queue = [10, 11, 12].map((id) => ({ id, name: `Track ${id}`, type: 'audiobook', artist: null, duration: 100 }));

describe('readalong', () => {
  it('finds the sentence at a time', () => {
    const { cues } = sync().tracks[0];
    expect([0, 2, 3.9, 4, 100].map((t) => sentenceAt(cues, t))).toEqual([1, 1, 1, 2, 3]);
    expect(sentenceAt([], 3)).toBe(-1);
  });

  it('finds the pages a track reads from, with a picture before them', () => {
    expect(pagesOf(documents, [[1, 0], [2, 3]])).toEqual([documents[1], documents[2]]);
    expect(pagesOf(documents, [[2, 0], [4, 3]])).toEqual([documents[1], documents[2], documents[3]]);
    expect(pagesOf(documents, [[4, 0]])).toEqual([documents[3]]);
    expect(pagesOf(documents, [])).toEqual([]);
    expect(pagesOf(documents, [[99, 0]])).toEqual([]);
  });

  it('plays a sentence two tracks have in the first of them', () => {
    const places = sentencePlaces(sync({ tracks: [{ track_id: 1, cues: [[7, 90]] }, { track_id: 2, cues: [[7, 0], [8, 3]] }] }));
    expect(places.get(7)).toEqual({ trackId: 1, start: 90 });
    expect(places.get(8)).toEqual({ trackId: 2, start: 3 });
  });
});

describe('the transcript box', () => {
  const segments = [{ start: 0, end: 9, text: 'it was light' }] as TranscriptSegment[];

  beforeEach(() => {
    bookId++;
    Element.prototype.scrollTo = vi.fn() as never;
    const content: EbookContent = { id: bookId, documents, styles: ['p{margin:0}'], fonts: [], files: 5 };
    vi.mocked(endpoints.getEbookContent).mockResolvedValue(content);
    vi.mocked(endpoints.getEbookSync).mockResolvedValue(sync());
    vi.mocked(endpoints.getTranscriptSegments).mockResolvedValue({ status: 'success', transcript: segments } as never);
    mocks.time = { position: 5, duration: 100 };
    mocks.player = {
      currentTrack: queue[0], playlist: { id: 1, name: 'Rain' }, queue, queueIndex: 0, upNext: [], playbackRate: 1,
      seek: vi.fn(), play: vi.fn(), playPlaylist: vi.fn(),
    };
  });
  afterEach(() => {
    cleanup();
    forgetPlayerText();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  const open = () => render(<MemoryRouter><FocusPlayerPage /></MemoryRouter>);
  const roots = () => [...document.querySelectorAll('.book-page > div')].map((h) => h.shadowRoot!);
  const all = (selector: string) => roots().flatMap((r) => [...r.querySelectorAll<HTMLElement>(selector)]);
  const now = () => all('[data-now]').map((el) => el.textContent);

  it('shows the pages of the book, with the sentence being read', async () => {
    const view = open();
    await waitFor(() => expect(now()).toEqual(['It was ', 'late', '.']));
    expect(screen.queryByText('it was light')).toBeNull();
    expect(roots()).toHaveLength(3);
    expect(all('img')[0].getAttribute('src')).toBe(`/api/ebooks/${bookId}/files/4/`);
    expect(roots()[1].querySelector('html[lang=en] > body.b > h1')?.textContent).toBe('One');
    expect(roots()[1].querySelectorAll('style')[1].textContent).toBe('p{margin:0}');
    mocks.time = { position: 9, duration: 100 };
    view.rerender(<MemoryRouter><FocusPlayerPage /></MemoryRouter>);
    expect(now()).toEqual(['Rain fell.']);
  });

  it('has the text at once when it was loaded before', async () => {
    await Promise.all([loadBook(1, 10), loadTranscript(10)]);
    open();
    expect(now()).toEqual(['It was ', 'late', '.']);
    cleanup();
    vi.mocked(endpoints.getEbookSync).mockResolvedValue({ id: null, tracks: [], waiting: [] });
    forgetPlayerText();
    await Promise.all([loadBook(1, 10), loadTranscript(10)]);
    open();
    expect(screen.getByText('it was light')).toBeTruthy();
    await act(async () => {});
  });

  it('plays from a sentence, also one in the next track', async () => {
    open();
    await waitFor(() => expect(now()).not.toEqual([]));
    fireEvent.click(all('i > [data-s="2"]')[0], { composed: true });
    expect(mocks.player.seek).toHaveBeenCalledWith(4);
    fireEvent.keyDown(all('[data-s="1"]')[0], { key: 'Enter', composed: true });
    expect(mocks.player.seek).toHaveBeenCalledWith(2);
    fireEvent.click(all('[data-s="4"]')[0], { composed: true });
    expect(mocks.player.playPlaylist).toHaveBeenCalledWith({ id: 1, name: 'Rain' }, queue, 1, { position: 1, exactPosition: true });
    fireEvent.click(all('h1')[0], { composed: true });
    expect(mocks.player.seek).toHaveBeenCalledTimes(2);
  });

  it('searches the book without hiding any of it', async () => {
    open();
    await waitFor(() => expect(now()).not.toEqual([]));
    const box = screen.getByLabelText('Search transcript');
    fireEvent.change(box, { target: { value: 'WAS late' } });
    expect(all('[data-match]')).toHaveLength(3);
    expect(screen.getByText('1 of 1')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'l' } });
    expect(screen.getByText('1 of 2')).toBeTruthy();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(screen.getByText('2 of 2')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'snow' } });
    expect(screen.getByText('No results')).toBeTruthy();
    expect(all('[data-match]')).toHaveLength(0);
  });

  it('shows the transcript for a track that is not in the book, and without a book', async () => {
    mocks.player.currentTrack = queue[2];
    const view = open();
    await screen.findByText('it was light');
    expect(roots()).toHaveLength(0);
    view.unmount();
    vi.mocked(endpoints.getEbookSync).mockResolvedValue({ id: null, tracks: [], waiting: [] });
    mocks.player.currentTrack = queue[0];
    open();
    await screen.findByText('it was light');
    expect(endpoints.getEbookContent).toHaveBeenCalledTimes(1);
  });

  it('finds what is typed plainly in text that is printed', async () => {
    vi.mocked(endpoints.getEbookContent).mockResolvedValue({
      id: bookId, styles: [], fonts: [], files: 0,
      documents: [page(1, 3, `<p>${text(3, 'Rain.')} ${text(1, 'I don\u2019t know, she won\u00addered.')} ${text(2, '\u201cYes.\u201d')}</p>`)],
    });
    open();
    await waitFor(() => expect(now()).not.toEqual([]));
    const box = screen.getByLabelText('Search transcript');
    for (const typed of ["don't", 'don\u2019t', 'wondered', '"yes']) {
      fireEvent.change(box, { target: { value: typed } });
      expect(screen.getByText('1 of 1')).toBeTruthy();
    }
  });

  it('only stops at sentences that can be played', async () => {
    open();
    await waitFor(() => expect(now()).not.toEqual([]));
    expect(all('[tabindex="0"]').map((el) => el.dataset.s)).toEqual(['1', '2', '3', '4']);
    cleanup();
    forgetPlayerText();
    vi.mocked(endpoints.getEbookSync).mockResolvedValue(sync({ tracks: [{ track_id: 10, cues: [[1, 2], [3, 8]] }] }));
    open();
    await waitFor(() => expect(now()).not.toEqual([]));
    expect(all('[tabindex="0"]').map((el) => el.dataset.s)).toEqual(['1', '3']);
  });

  it('shows the book of a track played on its own, without sentences of other tracks', async () => {
    mocks.player.playlist = null;
    vi.mocked(endpoints.getTrackEbookSync).mockResolvedValue(sync());
    open();
    await waitFor(() => expect(now()).toEqual(['It was ', 'late', '.']));
    expect(vi.mocked(endpoints.getTrackEbookSync).mock.calls[0][0]).toBe(10);
    expect(all('[data-play]').map((el) => el.dataset.s)).toEqual(['1', '2', '2', '2', '3']);
  });

  it('shows the transcript when the book cannot be loaded, and tries again', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(endpoints.getEbookContent).mockRejectedValueOnce(new Error('offline'));
    open();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText('it was light')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(now()).toEqual(['It was ', 'late', '.']);
  });

  it('shows the transcript while the server is slow to say whether there is a book', async () => {
    vi.useFakeTimers();
    vi.mocked(endpoints.getEbookSync).mockReturnValue(new Promise((resolve) => setTimeout(() => resolve(sync()), 8000)));
    open();
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(screen.queryByText('it was light')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(4500));
    expect(screen.getByText('it was light')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(now()).toEqual(['It was ', 'late', '.']);
  });

  it('has the tab from the start for a track with a transcript', async () => {
    mocks.player.currentTrack = { ...queue[0], transcript_status: 'completed' };
    const view = open();
    expect(screen.getByRole('tab', { name: 'Transcript' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('Loading…')).toBeTruthy();
    await waitFor(() => expect(now()).toEqual(['It was ', 'late', '.']));
    expect(screen.queryByText('Loading…')).toBeNull();
    // Not for good, when it turns out there is nothing.
    view.unmount();
    forgetPlayerText();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(endpoints.getTranscriptSegments).mockRejectedValue(new Error('offline'));
    vi.mocked(endpoints.getEbookSync).mockResolvedValue({ id: null, tracks: [], waiting: [] });
    open();
    await screen.findByText('the queue');
    expect(screen.queryByRole('tab', { name: 'Transcript' })).toBeNull();
  });

  it('says that a track is waiting, and shows the book once it is lined up', async () => {
    vi.useFakeTimers();
    vi.mocked(endpoints.getTranscriptSegments).mockResolvedValue({ status: 'none', transcript: [] } as never);
    vi.mocked(endpoints.getEbookSync).mockResolvedValue(sync({ tracks: [], waiting: [10] }));
    open();
    await act(() => vi.advanceTimersByTimeAsync(0));
    fireEvent.click(screen.getByRole('tab', { name: 'Transcript' }));
    expect(screen.getByText(/once this track is transcribed/)).toBeTruthy();
    vi.mocked(endpoints.getEbookSync).mockResolvedValue(sync());
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(now()).toEqual(['It was ', 'late', '.']);
  });
});
