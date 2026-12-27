import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GroupedBookmarks } from '../api/types';
import { ToastProvider } from '../components/Toasts';
import { openAt, forgetOpenAt } from '../reader/openAt';
import { getReaderPrefs, reloadReaderPrefs } from '../reader/prefs';
import BookmarksModal from './BookmarksModal';

const mocks = vi.hoisted(() => ({
  player: {} as Record<string, unknown>,
  api: {
    listGroupedBookmarks: vi.fn(), createBookmark: vi.fn(), deleteBookmark: vi.fn(), deleteEbookAnnotation: vi.fn(), getPlaylist: vi.fn(), playBookmark: vi.fn(),
  },
}));
vi.mock('../api/endpoints', () => mocks.api);
vi.mock('./context', () => ({ usePlayer: () => mocks.player, useOwnPlayer: () => mocks.player, usePlayerTime: () => ({ position: 65, duration: 100 }) }));

const rain = { id: 7, name: 'Rain' };
const chapters = [1, 2].map((id) => ({ id, name: `Chapter ${id}`, type: 'audiobook', duration: 1000, position: id === 2 ? 300 : 200, position_recorded_at_ms: 1, last_played: id === 2 ? '2026-12-01T00:00:00Z' : null }));
const audio = (id: number, name: string) => ({ id, name, track: { id: 1, name: 'Chapter 1' }, position: 90, playlist: rain, shuffle: false });
const list = (): GroupedBookmarks => ({
  bookmarks: [{ ...audio(1, 'A song'), playlist: null }],
  books: [{
    ebook_id: 70, playlist: rain, bookmarks: [
      { kind: 'book', id: 'x', start: [4, 2], text: 'It rained', note: 'Why?', track: { id: 1, name: 'Chapter 1' }, position: 61 },
      { kind: 'audio', ...audio(2, 'Good part') },
      { kind: 'book', id: 'y', start: [90, 3], text: 'It stopped', note: '', track: null, position: null },
    ],
  }],
});
const onHide = vi.fn();
const Path = () => <output>{useLocation().pathname}</output>;
const show = (path = '/tracks/') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider>
        <BookmarksModal show onHide={onHide} />
      </ToastProvider>
      <Routes><Route path="*" element={<Path />} /></Routes>
    </MemoryRouter>,
  );
const row = async (name: string) => within((await screen.findByText(name)).closest<HTMLElement>('li')!);
const pick = async (name: string) => fireEvent.click((await row(name)).getAllByRole('button')[0]);
const path = () => document.querySelector('output')!.textContent;

beforeEach(() => {
  localStorage.clear();
  reloadReaderPrefs();
  forgetOpenAt();
  mocks.player = {
    currentTrack: null, playlist: null, shuffle: false, deviceId: 'd', deviceName: 'Desk', claimStart: () => () => true,
    getPodcastPosition: (_: number, position: number) => position, playPlaylist: vi.fn(), loadPlaybackState: vi.fn(), followDevices: vi.fn(),
  };
  mocks.api.listGroupedBookmarks.mockImplementation(async () => list());
  mocks.api.getPlaylist.mockResolvedValue({ ...rain, kind: 'audiobook', items: chapters });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('BookmarksModal', () => {
  it('lists both kinds by book', async () => {
    show();
    const book = within(await screen.findByRole('region', { name: 'Rain' }));
    expect(book.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['It rainedChapter 1 · Why?1:01', 'Good partChapter 11:30', 'It stoppedPage in the book']);
    expect(book.queryByText('A song')).toBeNull();
    screen.getByText('A song');
  });

  it('plays one from the book from its sentence', async () => {
    show();
    await pick('It rained');
    await waitFor(() => expect(onHide).toHaveBeenCalled());
    expect(mocks.player.playPlaylist).toHaveBeenCalledWith(rain, chapters, 0, { position: 61, exactPosition: true });
    expect(path()).toBe('/tracks/');
  });

  it('plays one from the player as before', async () => {
    mocks.api.playBookmark.mockResolvedValue({ state: 'a state' });
    show();
    await pick('Good part');
    await waitFor(() => expect(mocks.player.loadPlaybackState).toHaveBeenCalledWith('a state'));
    expect(mocks.api.playBookmark).toHaveBeenCalledWith(2, { device_id: 'd', device_name: 'Desk' });
  });

  it('opens the page of one that is not lined up, without starting the book', async () => {
    show();
    await pick('It stopped');
    await waitFor(() => expect(path()).toBe('/play_focus/'));
    // At the chapter that was played last.
    expect(mocks.player.playPlaylist).toHaveBeenCalledWith(rain, chapters, 1, { autoplay: false });
    expect([getReaderPrefs().view, openAt(70), openAt(71)]).toEqual(['reader', [90, 3], null]);
  });

  it('leaves the audio alone when that book is in the player', async () => {
    mocks.player = { ...mocks.player, playlist: rain, currentTrack: chapters[0] };
    show('/play_focus/');
    await pick('It stopped');
    await waitFor(() => expect(onHide).toHaveBeenCalled());
    expect(mocks.api.getPlaylist).not.toHaveBeenCalled();
    expect(mocks.player.playPlaylist).not.toHaveBeenCalled();
    expect(openAt(70)).toEqual([90, 3]);
  });

  it('gives the page the focus, and lets go of the book once the player is closed', async () => {
    const at = (show: boolean, path: string) => (
      <MemoryRouter key={path} initialEntries={[path]}>
        <ToastProvider>
          <BookmarksModal show={show} onHide={onHide} />
        </ToastProvider>
        <div className="focus-sheet"><main tabIndex={-1}>The page</main></div>
        <Link to="/tracks/">close</Link>
      </MemoryRouter>
    );
    const view = render(at(true, '/play_focus/'));
    await pick('It stopped');
    await waitFor(() => expect(onHide).toHaveBeenCalled());
    view.rerender(at(false, '/play_focus/'));
    await waitFor(() => expect(document.activeElement?.textContent).toBe('The page'));
    expect(mocks.player.followDevices).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('close'));
    expect(mocks.player.followDevices).toHaveBeenCalledTimes(1);
  });

  it('says so when the chapter is gone', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.api.getPlaylist.mockResolvedValue({ ...rain, kind: 'audiobook', items: [chapters[1]] });
    show();
    await pick('It rained');
    await screen.findByText("Couldn't play the bookmark. Try again.");
    expect(onHide).not.toHaveBeenCalled();
  });

  it('deletes each where it is kept', async () => {
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(true);
    mocks.api.deleteEbookAnnotation.mockResolvedValue({});
    mocks.api.deleteBookmark.mockResolvedValue({});
    show();
    fireEvent.click((await row('It rained')).getByRole('button', { name: 'Delete It rained' }));
    await waitFor(() => expect(screen.queryByText('It rained')).toBeNull());
    expect(ask).toHaveBeenCalledWith('Delete this bookmark and its note?');
    expect(mocks.api.deleteEbookAnnotation).toHaveBeenCalledWith(70, 'x');
    fireEvent.click((await row('Good part')).getByRole('button', { name: 'Delete Good part' }));
    await waitFor(() => expect(screen.queryByText('Good part')).toBeNull());
    expect(mocks.api.deleteBookmark).toHaveBeenCalledWith(2);
    fireEvent.click((await row('It stopped')).getByRole('button', { name: 'Delete It stopped' }));
    // The book goes with its last one.
    await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
  });

  it('shows a new one where it belongs', async () => {
    mocks.api.createBookmark.mockResolvedValue({});
    show();
    await screen.findByText('A song');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.api.listGroupedBookmarks).toHaveBeenCalledTimes(2));
  });
});
