import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as endpoints from '../api/endpoints';
import type { EbookContent, EbookDocument, EbookSync, TranscriptSegment } from '../api/types';
import FocusPlayerPage from '../pages/FocusPlayerPage';
import { reloadReaderPrefs } from '../reader/prefs';
import { endJumpBack, getJumpBack } from './jumpBack';
import { forgetPlayerText, loadBook, loadTranscript } from './playerText';
import { pagesOf, sentenceAt, sentencePlaces } from './readalong';
import { setScrub } from './scrub';

const mocks = vi.hoisted(() => ({
  player: {} as Record<string, unknown>,
  time: { position: 0, duration: 100 },
  reader: { mounts: 0, crash: false },
}));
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
  RemoteDeviceNote: () => null, SeekBar: () => null, SpeedSelect: () => null, Transport: () => null, useSleepActive: () => false, useHasOtherDevices: () => false,
}));
vi.mock('./Queue', () => ({ QueueList: () => <p>the queue</p> }));
vi.mock('../reader/ReaderView', async () => {
  const { useEffect } = await import('react');
  return {
    default: ({ content, sync, onClose, onLeave }: Parameters<typeof import('../reader/ReaderView').default>[0]) => {
      useEffect(() => void mocks.reader.mounts++, []);
      if (mocks.reader.crash) throw new Error('crash');
      return (
        <main tabIndex={-1}>
          <p>reading {content.id} with {sync.tracks.length} tracks</p>
          <button onClick={onClose}>close</button>
          <button onClick={onLeave}>leave</button>
        </main>
      );
    },
  };
});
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
    setScrub(null);
    endJumpBack();
    localStorage.clear();
    reloadReaderPrefs();
    mocks.reader = { mounts: 0, crash: false };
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
    // In the app's font.
    expect(roots()[1].querySelectorAll('style')[2].textContent).toContain('font-family: var(--ll-font) !important');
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

  it('goes along with the seek bar, at once, also after the listener scrolled away', async () => {
    open();
    await waitFor(() => expect(now()).toEqual(['It was ', 'late', '.']));
    const scrollTo = vi.mocked(Element.prototype.scrollTo);
    const box = document.getElementById('transcript-content')!;
    fireEvent.wheel(box);
    box.scrollTop = 300;
    fireEvent.scroll(box);
    expect(screen.getByText('Jump to current line')).toBeTruthy();

    scrollTo.mockClear();
    act(() => setScrub(9));
    expect(now()).toEqual(['Rain fell.']);
    expect(screen.queryByText('Jump to current line')).toBeNull();
    expect(scrollTo).toHaveBeenCalled();
    act(() => setScrub(2));
    expect(now()).toEqual(['One']);
    expect(scrollTo.mock.calls.every(([options]) => (options as ScrollToOptions).behavior === 'auto')).toBe(true);
    // The scrolling that goes on after a finger lifted, and what it was moved by itself.
    box.scrollTop = 900;
    fireEvent.wheel(box);
    fireEvent.scroll(box);
    expect(screen.queryByText('Jump to current line')).toBeNull();
    act(() => setScrub(null));
    expect(now()).toEqual(['It was ', 'late', '.']);
  });

  it('goes along with the seek bar in a transcript, up to before its first line', async () => {
    vi.mocked(endpoints.getEbookSync).mockResolvedValue({ id: null, tracks: [], waiting: [] });
    const lines = ['first line', 'second line', 'third line'].map((text, i) => ({ start: 2 + i * 10, end: 12 + i * 10, text }));
    vi.mocked(endpoints.getTranscriptSegments).mockResolvedValue({ status: 'success', transcript: lines } as never);
    open();
    const third = await screen.findByText('third line');
    const scrollTo = vi.mocked(Element.prototype.scrollTo);
    act(() => setScrub(25));
    expect(third.className).toContain('active');
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ behavior: 'auto' }));
    scrollTo.mockClear();
    act(() => setScrub(0));
    expect(document.querySelector('.transcript-line.active')).toBeNull();
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ behavior: 'auto' }));
  });

  it('offers the way back from a sentence', async () => {
    open();
    await waitFor(() => expect(now()).not.toEqual([]));
    // Less than five seconds away.
    fireEvent.click(all('i > [data-s="2"]')[0], { composed: true });
    expect(getJumpBack()).toBeNull();
    fireEvent.click(all('[data-s="4"]')[0], { composed: true });
    expect(getJumpBack()?.point).toEqual({ kind: 'audio', trackId: 10, position: 5 });
    fireEvent.click(screen.getByRole('button', { name: 'Back to 0:05' }));
    expect(mocks.player.seek).toHaveBeenLastCalledWith(5);
  });

  it('shows links as text', async () => {
    vi.mocked(endpoints.getEbookContent).mockResolvedValue({
      id: bookId, styles: [], fonts: [], files: 0,
      documents: [page(1, 3, `<p>${text(1, 'One')} ${text(2, 'Two <a data-to="0#n" data-note="">1</a>')} ${text(3, 'Three')}</p>`)],
    });
    open();
    await waitFor(() => expect(now()).toEqual(['Two 1']));
    expect(all('a')).toHaveLength(1);
    expect(all('[data-to], [data-note], a[href], a[tabindex]')).toHaveLength(0);
  });

  describe('the e-reader', () => {
    const next = (view: ReturnType<typeof render>, track: number) => {
      mocks.player = { ...mocks.player, currentTrack: queue[track], queueIndex: track };
      view.rerender(<MemoryRouter><FocusPlayerPage /></MemoryRouter>);
    };

    it('takes the place of the player, and stays that way', async () => {
      open();
      fireEvent.click(await screen.findByRole('button', { name: 'Read the book' }));
      expect(screen.getByText(`reading ${bookId} with 2 tracks`)).toBeTruthy();
      expect(document.querySelectorAll('main')).toHaveLength(1);
      expect(document.activeElement).toBe(document.querySelector('main'));
      cleanup();
      open();
      expect(screen.getByText(/^reading/)).toBeTruthy();
      fireEvent.click(screen.getByText('leave'));
      expect(document.activeElement).toBe(document.querySelector('main.focus'));
      expect(now()).toEqual(['It was ', 'late', '.']);
    });

    it('goes on with the next track, also when the book cannot be asked for again', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const view = open();
      fireEvent.click(await screen.findByRole('button', { name: 'Read the book' }));
      const main = document.querySelector('main');
      let answer = (_: EbookSync) => {};
      vi.mocked(endpoints.getEbookSync).mockReturnValue(new Promise((resolve) => (answer = resolve)));
      next(view, 1);
      await act(async () => {});
      expect(document.querySelector('main')).toBe(main);
      await act(async () => answer(sync({ tracks: sync().tracks.slice(1) })));
      expect(screen.getByText(`reading ${bookId} with 1 tracks`)).toBeTruthy();
      vi.mocked(endpoints.getEbookSync).mockRejectedValue(new Error('offline'));
      next(view, 2);
      await act(async () => {});
      expect(document.querySelector('main')).toBe(main);
      expect(mocks.reader.mounts).toBe(1);
      expect(endpoints.getEbookContent).toHaveBeenCalledTimes(1);
    });

    it('is there before any track is lined up, while the transcript stays', async () => {
      vi.mocked(endpoints.getEbookSync).mockResolvedValue(sync({ tracks: [] }));
      open();
      const button = await screen.findByRole('button', { name: 'Read the book' });
      expect(screen.getByText('it was light')).toBeTruthy();
      fireEvent.click(button);
      expect(screen.getByText(`reading ${bookId} with 0 tracks`)).toBeTruthy();
    });

    it('asks again for a book that did not come', async () => {
      vi.useFakeTimers();
      vi.mocked(endpoints.getEbookSync).mockResolvedValue(sync({ tracks: [] }));
      vi.mocked(endpoints.getEbookContent).mockRejectedValueOnce(new Error('offline'));
      open();
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(screen.getByText('it was light')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Read the book' })).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(screen.getByRole('button', { name: 'Read the book' })).toBeTruthy();
    });

    it('is not there without a book or a track', async () => {
      localStorage.setItem('ll-reader', '{"view":"reader"}');
      reloadReaderPrefs();
      vi.mocked(endpoints.getEbookSync).mockResolvedValue({ id: null, tracks: [], waiting: [] });
      const view = open();
      await screen.findByText('it was light');
      expect(screen.queryByRole('button', { name: 'Read the book' })).toBeNull();
      mocks.player = { ...mocks.player, currentTrack: null };
      view.rerender(<MemoryRouter><FocusPlayerPage /></MemoryRouter>);
      expect(screen.getByText('No track selected')).toBeTruthy();
    });

    it('leads back to the player when it crashes', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      mocks.reader.crash = true;
      open();
      fireEvent.click(await screen.findByRole('button', { name: 'Read the book' }));
      expect(now()).toEqual(['It was ', 'late', '.']);
    });
  });
});
