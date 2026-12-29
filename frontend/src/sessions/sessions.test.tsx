// Shared sessions in the app: hosting one, and a friend's in place of the
// user's own player. The server and jsdom's <audio> are stubs.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import type { ContinueItem, HostedSession, JoinedSession, Person, SessionInvitation, SessionQueue } from '../api/types';
import { AuthProvider } from '../auth/AuthContext';
import { AppModalsProvider } from '../components/AppModals';
import { ContinueCard } from '../components/MediaCards';
import AccountMenu from '../components/shell/AccountMenu';
import { ToastProvider } from '../components/Toasts';
import { FriendsProvider } from '../friends/FriendsContext';
import FocusPlayerPage from '../pages/FocusPlayerPage';
import { usePlayer, type PlayableTrack } from '../player/context';
import PlayerBar from '../player/PlayerBar';
import { PlayerProvider } from '../player/PlayerProvider';
import InvitationBanner from './InvitationBanner';
import SessionSection from './SessionSection';
import { SharedSessionsProvider } from './SharedSessionsProvider';

const ann: Person = { id: 2, username: 'ann', avatar_url: null, avatar_color: '#1a6fb0' };
const own: PlayableTrack = { id: 11, name: 'My Song', artist: 'Me', type: 'song', duration: 200, icon_url: null, stream_url: '/track/11/stream/' };
const theirs = { ...own, id: 21, name: 'Their Song', artist: 'Band', stream_url: '/track/21/stream/', is_owner: false };

let hosting: HostedSession | null;
let invitations: SessionInvitation[];
let joined: JoinedSession | null;
let queue: SessionQueue;
let requests: Array<{ method: string; url: string; body: Record<string, unknown> | null }>;

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

function server(method: string, url: string, body: Record<string, unknown> | null): Response {
  if (url === '/api/session/') return json({ authenticated: true, user: { id: 1, username: 'me', avatar_url: null } });
  if (url === '/api/friends/') return json({ friends: [{ ...ann, status: 'visible', listening: null }], incoming: [], outgoing: [] });
  if (url === '/api/playback/') return json({ state: null, status: 'success', applied_state: true, server_time_ms: Date.now() });
  if (url === '/api/shared-sessions/') {
    if (method === 'GET') return json({ hosting, invitations });
    hosting = { id: 5, client: String(body!.client), members: [] };
    return json({ session: hosting }, 201);
  }
  if (url === '/api/shared-sessions/5/members/2/' && hosting) {
    hosting = { ...hosting, members: method === 'PUT' ? [{ ...ann, status: 'invited' }] : [] };
    return json({ session: hosting });
  }
  if (url === '/api/shared-sessions/5/') {
    if (method === 'DELETE') hosting = null;
    return hosting ? json({ session: hosting, server_time_ms: Date.now() }) : json({ status: 'success' }, method === 'DELETE' ? 200 : 404);
  }
  if (url === '/api/shared-sessions/7/queue/') return json(queue);
  if (url.startsWith('/api/shared-sessions/7/')) {
    if (method === 'DELETE') return json({ status: 'success' });
    return joined ? json({ session: { ...joined, server_time_ms: Date.now() } }) : json({ error: 'This shared session has ended.' }, 404);
  }
  return json({ error: 'not found' }, 404);
}

beforeEach(() => {
  hosting = null;
  invitations = [];
  joined = {
    id: 7, host: ann, listeners: [], track: theirs as never, next_track: null, playlist: null, book: null, queue_key: 'a',
    position: 30, is_playing: true, playback_rate: 1, recorded_at_ms: Date.now(), server_time_ms: 0,
  };
  queue = { track_id: 21, up_next: [], rest: [], chapters: null };
  requests = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const method = init?.method ?? 'GET';
    requests.push({ method, url, body });
    return server(method, url, body);
  }));
  // For react-bootstrap's Offcanvas.
  vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
  const proto = window.HTMLMediaElement.prototype;
  vi.spyOn(proto, 'load').mockImplementation(() => {});
  vi.spyOn(proto, 'readyState', 'get').mockReturnValue(4);
  vi.spyOn(proto, 'play').mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { configurable: true, value: false });
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  });
  vi.spyOn(proto, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    if (this.paused) return;
    Object.defineProperty(this, 'paused', { configurable: true, value: true });
    this.dispatchEvent(new Event('pause'));
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

function PlayOwn() {
  const { playTrack } = usePlayer();
  return <button onClick={() => playTrack(own)}>Play mine</button>;
}

const ownAudio = () => document.querySelector<HTMLAudioElement>('#audio-player')!;
const sent = (method: string, url: string) => requests.filter((r) => r.method === method && r.url === url);

async function renderApp(more?: ReactNode) {
  render(
    <MemoryRouter>
      <ToastProvider>
        <AuthProvider>
          <PlayerProvider>
            <FriendsProvider>
              <SharedSessionsProvider>
                <AppModalsProvider>
                  <InvitationBanner />
                  <PlayOwn />
                  {more}
                  <PlayerBar />
                  <AccountMenu />
                </AppModalsProvider>
              </SharedSessionsProvider>
            </FriendsProvider>
          </PlayerProvider>
        </AuthProvider>
      </ToastProvider>
    </MemoryRouter>,
  );
  await waitFor(() => expect(sent('GET', '/api/shared-sessions/').length).toBeGreaterThan(0));
  // The player has looked up what was played last.
  await act(() => new Promise((r) => setTimeout(r, 50)));
}

const invite = () => (invitations = [{ id: 7, host: ann, is_in: false, has_joined: false, invited_at_ms: 1 }]);

describe('a friend’s shared session', () => {
  it('takes the place of the own player until the user leaves', async () => {
    invite();
    await renderApp();
    fireEvent.click(screen.getByText('Play mine'));
    expect(await screen.findByText('My Song')).toBeTruthy();
    expect(ownAudio().paused).toBe(false);

    fireEvent.click(await screen.findByRole('button', { name: "Join ann's session" }));
    expect(await screen.findByText('Their Song')).toBeTruthy();
    expect(screen.getByText('Listening along with ann')).toBeTruthy();
    expect(screen.queryByText(/invites you/)).toBeNull();
    await waitFor(() => expect(ownAudio().paused).toBe(true));

    // Nothing to control it with, but the volume.
    for (const name of ['Pause', 'Play', 'Next track', 'Previous track']) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.queryByLabelText('Playback speed')).toBeNull();
    expect((screen.getByRole('slider', { name: 'Seek' }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('slider', { name: 'Volume' }) as HTMLInputElement).disabled).toBe(false);
    fireEvent.keyDown(document.body, { key: ' ' });
    fireEvent.click(screen.getByText('Play mine'));
    expect(await screen.findByText(/ann decides what plays/)).toBeTruthy();
    expect(ownAudio().paused).toBe(true);
    expect(screen.queryByText('My Song')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /^Leave/ }));
    expect(await screen.findByText('My Song')).toBeTruthy();
    expect(sent('DELETE', '/api/shared-sessions/7/join/')).toHaveLength(1);
    expect(ownAudio().paused).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(ownAudio().paused).toBe(false);
  });

  it('shows an invitation within seconds, but does not ask again while an answer is on its way', async () => {
    await renderApp();
    expect(screen.queryByText(/invites you/)).toBeNull();
    invite();
    expect(await screen.findByText('ann invites you to listen along.', {}, { timeout: 4000 })).toBeTruthy();
    vi.mocked(fetch).mockImplementation(() => new Promise(() => {}));
    vi.mocked(fetch).mockClear();
    await act(() => new Promise((r) => setTimeout(r, 6500)));
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/shared-sessions/')).toHaveLength(1);
  }, 15_000);

  it('leaves the place in their own things alone', async () => {
    invite();
    const chapters = [1, 2, 3].map((id) => ({ ...own, id, name: `Chapter ${id}`, type: 'audiobook' as const, duration: 3600, position: 0, position_recorded_at_ms: 0 }));
    const book = { id: 9, name: 'A Book' };
    joined = { ...joined!, track: chapters[0] as never, playlist: book, book: book.name, position: 1200 };
    const item = {
      track: { ...chapters[2], position: 60 }, playlist: book, image_url: null,
      book: { chapter: 3, chapter_count: 3, elapsed: 7260, duration: 10800 },
    } as unknown as ContinueItem;
    await renderApp(<ContinueCard item={item} />);
    const card = () => document.querySelector('.continue-card')!.textContent;
    const before = card();
    expect(before).toContain('Segment 3 · 59 min left');
    fireEvent.click(await screen.findByRole('button', { name: "Join ann's session" }));
    await screen.findByText('Listening along with ann');
    expect(card()).toBe(before);
  });

  const listed = (id: number, name: string, type: 'song' | 'audiobook' = 'song') => ({ id, name, artist: 'Band', type, duration: 600, icon_url: null });
  const joinIt = async () => fireEvent.click(await screen.findByRole('button', { name: "Join ann's session" }));
  const rows = (within_: HTMLElement) =>
    [...within_.querySelectorAll('.queue-row')].map((row) => `${row.querySelector('.track-name')!.textContent}${row.matches('[aria-current]') ? ' *' : ''}`);

  it('shows what plays next, only to look at', async () => {
    invite();
    queue = { track_id: 21, up_next: [listed(30, 'By hand')], rest: [listed(22, 'Second'), listed(23, 'Third')], chapters: null };
    await renderApp();
    await joinIt();
    await screen.findByText('Listening along with ann');
    fireEvent.click(screen.getByRole('button', { name: 'Queue' }));
    const panel = await screen.findByRole('dialog', { name: 'Queue' });
    await waitFor(() => expect(rows(panel)).toEqual(['Their Song *', 'By hand', 'Second', 'Third']));
    expect(within(panel).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Close']);
    expect(within(panel).getByText(/Next from/).textContent).toBe('Next from this playlist');
    // Asked for again only when it changed.
    expect(sent('GET', '/api/shared-sessions/7/queue/')).toHaveLength(1);
    queue = { ...queue, up_next: [] };
    joined = { ...joined!, queue_key: 'b' };
    await waitFor(() => expect(rows(panel)).toEqual(['Their Song *', 'Second', 'Third']), { timeout: 4000 });
    expect(sent('GET', '/api/shared-sessions/7/queue/')).toHaveLength(2);
  });

  it('shows the chapters of a book that is not shared with them', async () => {
    invite();
    const chapters = [20, 21, 22].map((id) => listed(id, `Chapter ${id - 19}`, 'audiobook'));
    joined = { ...joined!, track: { ...theirs, ...chapters[1] } as never, book: 'A Book' };
    queue = { track_id: 21, up_next: [], rest: [chapters[2]], chapters };
    await renderApp(<FocusPlayerPage />);
    await joinIt();
    const panel = await screen.findByRole('region', { name: 'Segments' });
    expect(rows(panel)).toEqual(['Chapter 1', 'Chapter 2 *', 'Chapter 3']);
    expect(within(panel).queryAllByRole('button')).toEqual([]);
    expect(within(panel).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Segments']);
    expect(document.querySelector('.focus-from')!.textContent).toBe('A Book');
    expect(document.querySelector('.focus-player')!.textContent).toMatch(/Segment 2 of 3 · .* left in book/);
  });

  it('can be dismissed, and joined later from the friends page', async () => {
    invite();
    await renderApp(<SessionSection />);
    await screen.findByText('ann invites you to listen along.');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/invites you/)).toBeNull();
    fireEvent.click(within(screen.getByRole('region', { name: 'Listen together' })).getByRole('button', { name: "Join ann's session" }));
    await screen.findByText('Their Song');
    const section = screen.getByRole('region', { name: "ann's session" });
    // The button that was pressed is gone.
    await waitFor(() => expect(document.activeElement).toBe(within(section).getByRole('heading')));
    fireEvent.click(within(section).getByText('Leave session'));
    expect(await screen.findByRole('region', { name: 'Listen together' })).toBeTruthy();
  });

  it('leaves the focus alone when a session starts or ends elsewhere', async () => {
    await renderApp(<SessionSection />);
    const heading = await screen.findByRole('heading', { name: 'Listen together' });
    hosting = { id: 5, client: 'another', members: [] };
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    await screen.findByText('Your session is open in another tab or on another device.');
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(document.activeElement).not.toBe(heading);
  });

  it('says so when it ended', async () => {
    invite();
    await renderApp();
    const button = await screen.findByRole('button', { name: "Join ann's session" });
    joined = null;
    invitations = [];
    fireEvent.click(button);
    expect(await screen.findByText('This shared session has ended.')).toBeTruthy();
    expect(screen.queryByText('Their Song')).toBeNull();
  });
});

describe('the user’s own shared session', () => {
  it('is started, tells what plays, and is ended', async () => {
    await renderApp(<SessionSection />);
    fireEvent.click(screen.getByText('Play mine'));
    fireEvent.click(await screen.findByRole('button', { name: 'Start a session' }));

    const search = await screen.findByRole('combobox', { name: 'Add friends' });
    expect(sent('POST', '/api/shared-sessions/')[0].body).toMatchObject({ track_id: 11, is_playing: true, next_track_id: null });
    fireEvent.click(search);
    fireEvent.click(screen.getByRole('option', { name: /ann/ }));
    expect(await screen.findByText('Invited')).toBeTruthy();

    hosting = { ...hosting!, members: [{ ...ann, status: 'listening' }] };
    fireEvent.click(screen.getByRole('button', { name: 'Pause', hidden: true }));
    await waitFor(() => expect(sent('POST', '/api/shared-sessions/5/').at(-1)?.body).toMatchObject({ track_id: 11, is_playing: false }));
    expect(await screen.findByText('Listening')).toBeTruthy();
    expect(screen.getByText('ann is listening along.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'End session' }));
    expect(await screen.findByRole('button', { name: 'Start a session' })).toBeTruthy();
    expect(hosting).toBeNull();
  });

  it('goes on after a reload', async () => {
    hosting = { id: 5, client: 'tab', members: [] };
    sessionStorage.setItem('ll-shared-session', JSON.stringify({ id: 5, client: 'tab' }));
    await renderApp();
    await waitFor(() => expect(sent('POST', '/api/shared-sessions/5/')[0]?.body).toMatchObject({ client: 'tab', track_id: null }));
  });

  it('is only ended from another tab', async () => {
    hosting = { id: 5, client: 'another', members: [] };
    await renderApp(<SessionSection />);
    expect(await screen.findByText('Your session is open in another tab or on another device.')).toBeTruthy();
    expect(sent('POST', '/api/shared-sessions/5/')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'End session' }));
    expect(await screen.findByRole('button', { name: 'Start a session' })).toBeTruthy();
  });

  it('ends when the user logs out', async () => {
    await renderApp(<SessionSection />);
    fireEvent.click(await screen.findByRole('button', { name: 'Start a session' }));
    await screen.findByRole('combobox', { name: 'Add friends' });
    fireEvent.click(screen.getByRole('button', { name: /^Account/, hidden: true }));
    fireEvent.click(await screen.findByText('Log out'));
    await waitFor(() => expect(sent('DELETE', '/api/shared-sessions/5/')).toHaveLength(1));
  });
});
