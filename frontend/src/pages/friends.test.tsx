import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import {
  acceptFriendRequest,
  askFriend,
  endFriendship,
  getFriends,
  getPlaylistFriends,
  getPlaylistShares,
  listPlaylistsPage,
  putPrivacy,
  sharePlaylist,
  showPlaylistFriends,
  unsharePlaylist,
} from '../api/endpoints';
import type { BookPlace, Friend, FriendsInfo, Track } from '../api/types';
import { AuthProvider } from '../auth/AuthContext';
import BookProgress from '../components/playlists/BookProgress';
import { clusterMarkers } from '../components/playlists/markers';
import ShareModal from '../components/playlists/ShareModal';
import { ToastProvider } from '../components/Toasts';
import { FriendsProvider, RequestCount } from '../friends/FriendsContext';
import { PlayerProvider } from '../player/PlayerProvider';
import FriendsPage from './FriendsPage';
import ProfilePage from './ProfilePage';

vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  getSession: vi.fn(async () => ({
    authenticated: true,
    user: { id: 1, username: 'jane', avatar_url: null, appearance: null, share_listening: true },
  })),
  getPlayback: vi.fn(async () => ({ state: null, server_time_ms: Date.now() })),
  getProfile: vi.fn(async () => {
    throw new Error('offline');
  }),
  listPlaylistsPage: vi.fn(),
  getFriends: vi.fn(),
  askFriend: vi.fn(),
  acceptFriendRequest: vi.fn(async () => ({ status: 'success' })),
  dropFriendRequest: vi.fn(async () => ({ status: 'success' })),
  endFriendship: vi.fn(async () => ({ status: 'success' })),
  getPlaylistFriends: vi.fn(),
  getPlaylistShares: vi.fn(),
  sharePlaylist: vi.fn(async () => ({ status: 'success' })),
  unsharePlaylist: vi.fn(async () => ({ status: 'success' })),
  showPlaylistFriends: vi.fn(),
  putPrivacy: vi.fn(),
}));

const person = (id: number, username: string) => ({ id, username, avatar_url: null, avatar_color: '#1a6fb0' });
const friend = (id: number, username: string, more: Partial<Friend> = {}): Friend => ({
  ...person(id, username),
  status: 'idle',
  listening: null,
  ...more,
});
const info = (more: Partial<FriendsInfo> = {}): FriendsInfo => ({ friends: [], incoming: [], outgoing: [], ...more });

const renderPage = (page: React.ReactNode) =>
  render(
    <MemoryRouter initialEntries={['/friends/']}>
      <ToastProvider>
        <AuthProvider>
          <PlayerProvider>
            <FriendsProvider>{page}</FriendsProvider>
          </PlayerProvider>
        </AuthProvider>
      </ToastProvider>
    </MemoryRouter>,
  );

const row = (name: string) => screen.getByText(name).closest('li')!;

beforeEach(() => {
  vi.mocked(getFriends).mockResolvedValue(info());
  vi.mocked(listPlaylistsPage).mockResolvedValue({ results: [], count: 0, page: 1, num_pages: 1 } as never);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('FriendsPage', () => {
  it('shows what friends listen to, with a link only to a playlist the user can open', async () => {
    const chapter = { name: 'Chapter 3', artist: 'An author', type: 'audiobook' as const, book: 'A Book', image_url: null };
    vi.mocked(getFriends).mockResolvedValue(
      info({
        friends: [
          friend(2, 'ann', { status: 'listening', listening: { ...chapter, playlist_id: 7 } }),
          friend(3, 'ben', { status: 'listening', listening: { ...chapter, playlist_id: null } }),
          friend(4, 'cat'),
          friend(5, 'dan', { status: 'private' }),
        ],
      }),
    );
    renderPage(<FriendsPage />);
    await screen.findByText('ann');
    expect(within(row('ann')).getByRole('link', { name: 'Chapter 3 · A Book' }).getAttribute('href')).toBe('/playlists/7/');
    expect(within(row('ben')).queryByRole('link')).toBeNull();
    expect(row('ben').textContent).toContain('Chapter 3 · A Book');
    expect(row('cat').textContent).toContain('Not listening');
    expect(row('dan').textContent).toContain('Private');
  });

  it('sends a request, and says why one was refused', async () => {
    renderPage(<FriendsPage />);
    await screen.findByText('No friends yet');
    const send = screen.getByRole('button', { name: 'Send request' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);

    vi.mocked(askFriend).mockRejectedValueOnce(new ApiError(400, 'Invalid', { username: ['No user has this username.'] }));
    fireEvent.change(screen.getByLabelText('Add a friend'), { target: { value: 'nobody' } });
    fireEvent.click(send);
    expect(await screen.findByText('No user has this username.')).toBeTruthy();

    vi.mocked(askFriend).mockResolvedValueOnce({ status: 'requested', username: 'ann' });
    vi.mocked(getFriends).mockResolvedValue(info({ outgoing: [{ id: 9, user: person(2, 'ann'), created_at: '2026-01-01T00:00:00Z' }] }));
    fireEvent.change(screen.getByLabelText('Add a friend'), { target: { value: 'ann' } });
    expect(screen.queryByText('No user has this username.')).toBeNull();
    fireEvent.click(send);
    expect(await screen.findByRole('button', { name: 'Cancel the request to ann' })).toBeTruthy();
  });

  it('accepts a request, and the number of them goes away', async () => {
    vi.mocked(getFriends).mockResolvedValue(info({ incoming: [{ id: 9, user: person(2, 'ann'), created_at: '2026-01-01T00:00:00Z' }] }));
    renderPage(
      <>
        <RequestCount />
        <FriendsPage />
      </>,
    );
    const accept = await screen.findByRole('button', { name: 'Accept ann' });
    expect(document.querySelector('.request-count')?.textContent).toBe('1 friend request');
    vi.mocked(getFriends).mockResolvedValue(info({ friends: [friend(2, 'ann')] }));
    fireEvent.click(accept);
    expect(await screen.findByText('Not listening')).toBeTruthy();
    expect(acceptFriendRequest).toHaveBeenCalledWith(9);
    expect(document.querySelector('.request-count')).toBeNull();
  });

  it('asks before removing a friend', async () => {
    vi.mocked(getFriends).mockResolvedValue(info({ friends: [friend(2, 'ann')] }));
    renderPage(<FriendsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove ann' }));
    expect(endFriendship).not.toHaveBeenCalled();
    vi.mocked(getFriends).mockResolvedValue(info());
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('No friends yet')).toBeTruthy();
    expect(endFriendship).toHaveBeenCalledWith(2);
  });

  it('counts a friendship the other one ended first as ended', async () => {
    vi.mocked(getFriends).mockResolvedValue(info({ friends: [friend(2, 'ann')] }));
    vi.mocked(endFriendship).mockRejectedValueOnce(new ApiError(404, 'Not found.'));
    renderPage(<FriendsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove ann' }));
    vi.mocked(getFriends).mockResolvedValue(info());
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('No friends yet')).toBeTruthy();
    expect(screen.queryByText('Not found.')).toBeNull();
  });

  it('keeps the friends but not their activity when the server is gone', async () => {
    vi.mocked(getFriends).mockResolvedValue(info({ friends: [friend(2, 'ann')] }));
    renderPage(<FriendsPage />);
    await screen.findByText('Not listening');
    vi.mocked(getFriends).mockRejectedValue(new Error('offline'));
    await act(async () => void window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(screen.queryByText('Not listening')).toBeNull());
    expect(screen.getByText('ann')).toBeTruthy();
  });
});

describe('ShareModal', () => {
  const people = [
    { ...person(2, 'ann'), is_friend: true, has_access: false },
    { ...person(3, 'ben'), is_friend: true, has_access: true },
    { ...person(4, 'cat'), is_friend: false, has_access: true },
    { ...person(5, 'dan'), is_friend: true, has_access: false },
  ];
  const onHide = vi.fn();
  const open = () => renderPage(<ShareModal playlist={{ id: 5, name: 'Mix' }} isBook={false} onHide={onHide} />);
  const options = () => screen.queryAllByRole('option').map((o) => o.lastElementChild!.textContent);
  const withAccess = () => within(screen.getByRole('list', { name: 'People with access' })).getAllByRole('listitem').map((li) => li.querySelector('.text-break')!.textContent);

  it('finds a friend by name, shares with them and lists who has access', async () => {
    vi.mocked(getPlaylistShares).mockResolvedValue({ people });
    open();
    const field = await screen.findByRole('combobox', { name: 'Add friends' });
    expect(withAccess()).toEqual(['jane (you)', 'ben', 'cat']);
    expect(field.getAttribute('aria-expanded')).toBe('false');

    // Only friends it isn't shared with.
    fireEvent.click(field);
    expect(options()).toEqual(['ann', 'dan']);
    fireEvent.change(field, { target: { value: 'DA' } });
    expect(options()).toEqual(['dan']);
    fireEvent.click(screen.getByRole('option'));
    await waitFor(() => expect(sharePlaylist).toHaveBeenCalledWith(5, 5));
    expect(withAccess()).toEqual(['jane (you)', 'ben', 'cat', 'dan']);
    expect((field as HTMLInputElement).value).toBe('');
    expect(field.getAttribute('aria-expanded')).toBe('false');
  });

  it('works with the keyboard', async () => {
    vi.mocked(getPlaylistShares).mockResolvedValue({ people });
    open();
    const field = await screen.findByRole('combobox', { name: 'Add friends' });
    const active = () => document.getElementById(field.getAttribute('aria-activedescendant') ?? '')?.textContent;
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(sharePlaylist).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    expect(active()).toContain('ann');
    fireEvent.keyDown(field, { key: 'ArrowUp' });
    expect(active()).toContain('dan');
    // Escape closes the list first, then the dialog.
    fireEvent.keyDown(field, { key: 'Escape', code: 'Escape' });
    expect(field.getAttribute('aria-expanded')).toBe('false');
    expect(onHide).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'Escape', code: 'Escape' });
    expect(onHide).toHaveBeenCalledOnce();
    fireEvent.change(field, { target: { value: 'an' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(sharePlaylist).toHaveBeenCalledWith(5, 2));
    fireEvent.change(field, { target: { value: 'ben' } });
    expect(screen.getByText('No friend with this name')).toBeTruthy();
  });

  it('stops sharing, and offers only friends again', async () => {
    vi.mocked(getPlaylistShares).mockResolvedValue({ people });
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Stop sharing with cat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop sharing with ben' }));
    await waitFor(() => expect(unsharePlaylist).toHaveBeenCalledTimes(2));
    expect(withAccess()).toEqual(['jane (you)']);
    fireEvent.click(screen.getByRole('combobox'));
    expect(options()).toEqual(['ann', 'ben', 'dan']);
  });

  it('goes back when it could not be saved', async () => {
    vi.mocked(getPlaylistShares).mockResolvedValue({ people });
    vi.mocked(sharePlaylist).mockRejectedValueOnce(new ApiError(400, 'You can only share with friends.'));
    open();
    fireEvent.click(await screen.findByRole('combobox'));
    fireEvent.click(screen.getAllByRole('option')[0]);
    expect(withAccess()).toContain('ann');
    expect(await screen.findByText('You can only share with friends.')).toBeTruthy();
    expect(withAccess()).not.toContain('ann');
  });

  it('saves the latest choice when it changes during a request', async () => {
    vi.mocked(getPlaylistShares).mockResolvedValue({ people });
    let shared = () => {};
    vi.mocked(sharePlaylist).mockImplementationOnce(() => new Promise((resolve) => (shared = () => resolve({ status: 'ok' } as never))));
    open();
    fireEvent.click(await screen.findByRole('combobox'));
    fireEvent.click(screen.getAllByRole('option')[0]);
    // Picked the wrong one: taken back before the server has answered.
    fireEvent.click(screen.getByRole('button', { name: 'Stop sharing with ann' }));
    expect(withAccess()).not.toContain('ann');
    expect(unsharePlaylist).not.toHaveBeenCalled();
    shared();
    await waitFor(() => expect(unsharePlaylist).toHaveBeenCalledWith(5, 2));
    expect(await screen.findByText('No longer shared with ann.')).toBeTruthy();
    expect(withAccess()).not.toContain('ann');
    expect(sharePlaylist).toHaveBeenCalledOnce();
  });

  it('leaves the Enter that accepts text of an input method alone', async () => {
    vi.mocked(getPlaylistShares).mockResolvedValue({ people });
    open();
    const field = await screen.findByRole('combobox');
    fireEvent.change(field, { target: { value: 'a' } });
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 });
    expect(sharePlaylist).not.toHaveBeenCalled();
    expect(field.getAttribute('aria-expanded')).toBe('true');
  });

  it('leads to the friends page without friends', async () => {
    vi.mocked(getPlaylistShares).mockResolvedValue({ people: [people[2]] });
    open();
    expect((await screen.findByRole('link', { name: 'Add a friend' })).getAttribute('href')).toBe('/friends/');
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(withAccess()).toEqual(['jane (you)', 'cat']);
  });
});

describe("whether friends' positions are shown", () => {
  const book = { id: 5, name: 'A Book' };

  it('is a setting for each audiobook, saved or put back', async () => {
    vi.mocked(getPlaylistShares).mockResolvedValue({ people: [] });
    vi.mocked(getPlaylistFriends).mockResolvedValue({ shown: true, people: [] });
    renderPage(<ShareModal playlist={book} isBook onHide={() => {}} />);
    const setting = (await screen.findByRole('switch', { name: "Show friends' positions" })) as HTMLInputElement;
    await waitFor(() => expect(setting.checked).toBe(true));
    vi.mocked(showPlaylistFriends).mockResolvedValueOnce({ shown: false, people: [] });
    fireEvent.click(setting);
    await waitFor(() => expect(showPlaylistFriends).toHaveBeenCalledWith(5, false));
    expect(setting.checked).toBe(false);
    await act(async () => {});

    vi.mocked(showPlaylistFriends).mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(setting);
    await waitFor(() => expect(showPlaylistFriends).toHaveBeenLastCalledWith(5, true));
    await waitFor(() => expect(setting.checked).toBe(false));
  });

  it('is there for whom it is shared with, without who else has it', async () => {
    vi.mocked(getPlaylistFriends).mockResolvedValue({ shown: false, people: [] });
    renderPage(<ShareModal playlist={book} isBook owner={{ owner_username: 'ann' }} onHide={() => {}} />);
    const setting = (await screen.findByRole('switch')) as HTMLInputElement;
    await waitFor(() => expect(setting.disabled).toBe(false));
    expect(setting.checked).toBe(false);
    expect(screen.getByRole('dialog', { name: 'Sharing' }).textContent).toContain('annOwner');
    expect(getPlaylistShares).not.toHaveBeenCalled();
  });

  it('is not there for music', async () => {
    vi.mocked(getPlaylistShares).mockResolvedValue({ people: [] });
    renderPage(<ShareModal playlist={book} isBook={false} onHide={() => {}} />);
    await screen.findByText('People with access');
    expect(screen.queryByRole('switch')).toBeNull();
  });
});

describe('friends on the progress bar of an audiobook', () => {
  const place = (id: number, username: string, more: Partial<BookPlace> = {}): BookPlace => ({
    ...person(id, username),
    status: 'started',
    chapter: 2,
    chapter_count: 4,
    track_id: 32,
    position: 0,
    elapsed: 1800,
    duration: 7200,
    ...more,
  });
  const chapters = [31, 32, 33, 34].map((id) => ({ id, name: `Chapter ${id}`, type: 'audiobook', duration: 1800, position: 0 })) as Track[];
  const finished = { status: 'finished', chapter: null, track_id: null, elapsed: 7200 } as const;
  const renderBook = (more: Partial<Parameters<typeof BookProgress>[0]> = {}) =>
    renderPage(
      <BookProgress playlist={{ id: 5, name: 'A Book' }} items={chapters} resumeAt={null} positionOf={() => 0} version={0} onJump={() => {}} {...more} />,
    );
  const markers = () => within(screen.getByRole('group', { name: 'Friends in this book' })).getAllByRole('button', { expanded: false });

  it('shows who has a place in it, and where, before the user has started', async () => {
    vi.mocked(getPlaylistFriends).mockResolvedValue({
      shown: true,
      people: [
        place(2, 'ann', finished),
        place(3, 'ben'),
        place(4, 'cat', { status: 'not_started', chapter: null, track_id: null, elapsed: 0 }),
        place(5, 'dan', { status: 'private', chapter: null, track_id: null, elapsed: 0 }),
      ],
    });
    // The bar has no width in jsdom, where every marker would be one.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400);
    renderBook();
    await screen.findByRole('group', { name: 'Friends in this book' });
    expect(markers().map((m) => m.getAttribute('aria-label'))).toEqual(['ben: Segment 2 of 4 · 1 hr 30 min left, 30 min ahead of you', 'ann: Finished, 2 hr ahead of you']);
    expect(markers().map((m) => m.parentElement!.style.left)).toEqual(['25%', '100%']);
    expect(screen.getByText('Not started')).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('0');
    vi.restoreAllMocks();
  });

  it('opens by pointing at it, and leads to where they are', async () => {
    const onJump = vi.fn();
    const ben = place(3, 'ben');
    vi.mocked(getPlaylistFriends).mockResolvedValue({ shown: true, people: [ben, place(2, 'ann', finished)] });
    renderBook({ onJump });
    // One marker for both (no width).
    const marker = await screen.findByRole('button', { name: /ben: .*; ann: Finished/ });
    fireEvent(marker, Object.assign(new MouseEvent('pointerover', { bubbles: true }), { pointerType: 'mouse' }));
    expect(await screen.findByRole('button', { name: /^Jump to/ })).toBeTruthy();
    // Clicking it keeps open what pointing at it opened.
    fireEvent(marker, Object.assign(new MouseEvent('pointerdown', { bubbles: true }), { pointerType: 'mouse' }));
    fireEvent.click(marker, { detail: 1 });
    // ann is at the end: nothing to go to.
    expect(await screen.findAllByRole('button', { name: /^Jump to/ })).toHaveLength(1);
    const jump = screen.getByRole('button', { name: 'Jump to where ben is' });
    jump.focus();
    fireEvent.click(jump);
    expect(onJump).toHaveBeenCalledWith(ben);
    expect(document.activeElement).toBe(marker);
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Jump to/ })).toBeNull());
  });

  it('says who is ahead of the user and who is behind', async () => {
    vi.mocked(getPlaylistFriends).mockResolvedValue({
      shown: true,
      people: [place(2, 'ann', { elapsed: 5000 }), place(3, 'ben', { elapsed: 3690 }), place(4, 'cat', { elapsed: 1800 })],
    });
    // An hour, a minute and a half into the book.
    renderBook({ resumeAt: 2, positionOf: () => 90 });
    const label = (await screen.findByRole('button', { name: /ann: / })).getAttribute('aria-label')!;
    expect(label.split('; ').map((s) => s.split(', ')[1])).toEqual(['32 min behind you', 'Same place as you', '22 min ahead of you']);
  });

  it('is only there for books someone has started', async () => {
    vi.mocked(getPlaylistFriends).mockResolvedValue({ shown: true, people: [] });
    const { container } = renderBook();
    await waitFor(() => expect(getPlaylistFriends).toHaveBeenCalled());
    expect(container.querySelector('.book-progress')).toBeNull();
  });

  it('puts those who are close together in one marker', () => {
    const at = (id: number, elapsed: number) => place(id, `f${id}`, { elapsed });
    const ids = (width: number, ...places: BookPlace[]) => clusterMarkers(places, width).map((c) => c.people.map((p) => p.id));
    // 720 px for 7200 s: a picture is 260 s wide.
    expect(ids(720, at(1, 0), at(2, 300), at(3, 600))).toEqual([[1], [2], [3]]);
    expect(ids(720, at(3, 600), at(2, 200), at(1, 0))).toEqual([[1, 2], [3]]);
    // Two that become one are wider, and reach the one before.
    expect(ids(720, at(1, 0), at(2, 270), at(3, 380))).toEqual([[1, 2, 3]]);
    expect(clusterMarkers([at(1, 7200)], 720)[0].at).toBe(1);
    // On the bar of one track.
    const inTrack = (p: BookPlace) => p.position / 1800;
    const [one] = clusterMarkers([place(1, 'f1', { position: 900 })], 720, inTrack);
    expect(one.at).toBe(0.5);
  });
});

describe('privacy setting', () => {
  it('is saved, or goes back', async () => {
    renderPage(<ProfilePage />);
    const share = (await screen.findByRole('switch', { name: "Show friends what I'm listening to" })) as HTMLInputElement;
    expect(share.checked).toBe(true);

    vi.mocked(putPrivacy).mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(share);
    await screen.findByText("Couldn't reach the server. Nothing was changed.");
    expect(share.checked).toBe(true);

    vi.mocked(putPrivacy).mockResolvedValueOnce({ user: { id: 1, username: 'jane', avatar_url: null, share_listening: false } });
    fireEvent.click(share);
    await waitFor(() => expect(putPrivacy).toHaveBeenLastCalledWith({ share_listening: false }));
    await waitFor(() => expect(share.checked).toBe(false));

    // The other one is its own setting.
    const progress = screen.getByRole('switch', { name: 'Show friends where I am in audiobooks we share' }) as HTMLInputElement;
    expect(progress.checked).toBe(true);
    vi.mocked(putPrivacy).mockResolvedValueOnce({ user: { id: 1, username: 'jane', avatar_url: null, share_listening: false, share_progress: false } });
    fireEvent.click(progress);
    await waitFor(() => expect(putPrivacy).toHaveBeenLastCalledWith({ share_progress: false }));
    await waitFor(() => expect(progress.checked).toBe(false));
  });
});
