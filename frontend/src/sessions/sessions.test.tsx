// Shared sessions in the app: hosting one, and a friend's in place of the
// user's own player. The server and jsdom's <audio> are stubs.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import type { ContinueItem, HostedSession, JoinedSession, Person, SessionCommand, SessionInvitation, SessionQueue } from '../api/types';
import { AuthProvider } from '../auth/AuthContext';
import { AppModalsProvider } from '../components/AppModals';
import { ContinueCard } from '../components/MediaCards';
import AccountMenu from '../components/shell/AccountMenu';
import { ToastProvider } from '../components/Toasts';
import { FriendsProvider } from '../friends/FriendsContext';
import FocusPlayerPage from '../pages/FocusPlayerPage';
import FriendsPage from '../pages/FriendsPage';
import { usePlayer, type PlayableTrack } from '../player/context';
import PlayerBar from '../player/PlayerBar';
import { PlayerProvider } from '../player/PlayerProvider';
import InvitationBanner from './InvitationBanner';
import SessionSection from './SessionSection';
import { SharedSessionsProvider } from './SharedSessionsProvider';

const ann: Person = { id: 2, username: 'ann', avatar_url: null, avatar_color: '#1a6fb0' };
const cat: Person = { ...ann, id: 3, username: 'cat' };
const own: PlayableTrack = { id: 11, name: 'My Song', artist: 'Me', type: 'song', duration: 200, icon_url: null, stream_url: '/track/11/stream/' };
const theirs = { ...own, id: 21, name: 'Their Song', artist: 'Band', stream_url: '/track/21/stream/', is_owner: false };

let hosting: HostedSession | null;
let invitations: SessionInvitation[];
let joined: JoinedSession | null;
let queue: SessionQueue;
let commands: SessionCommand[];
let requests: Array<{ method: string; url: string; body: Record<string, unknown> | null }>;

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

function server(method: string, url: string, body: Record<string, unknown> | null): Response {
  if (url === '/api/session/') return json({ authenticated: true, user: { id: 1, username: 'me', avatar_url: null } });
  if (url === '/api/friends/') return json({ friends: [ann, cat].map((p) => ({ ...p, status: 'idle', listening: null })), incoming: [], outgoing: [] });
  if (url === '/api/playback/') return json({ state: null, status: 'success', applied_state: true, server_time_ms: Date.now() });
  if (url === '/api/shared-sessions/') {
    if (method === 'GET') return json({ hosting, invitations });
    hosting = { id: 5, client: String(body!.client), members: [] };
    return json({ session: hosting }, 201);
  }
  if (url === '/api/shared-sessions/5/members/2/' && hosting) {
    const can_control = !!body?.can_control;
    if (method === 'PATCH') hosting = { ...hosting, members: hosting.members.map((m) => ({ ...m, can_control })) };
    else hosting = { ...hosting, members: method === 'PUT' ? [{ ...ann, status: 'invited', can_control }] : [] };
    return json({ session: hosting });
  }
  if (url === '/api/shared-sessions/5/') {
    if (method === 'DELETE') hosting = null;
    return hosting ? json({ session: hosting, server_time_ms: Date.now() }) : json({ status: 'success' }, method === 'DELETE' ? 200 : 404);
  }
  if (url.startsWith('/api/shared-sessions/5/commands/')) return json({ commands: commands.splice(0) });
  if (url === '/api/shared-sessions/7/commands/') return json({ status: 'success' });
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
    id: 7, host: ann, can_control: false, listeners: [], track: theirs as never, next_track: null, playlist: null, book: null, queue_key: 'a',
    position: 30, is_playing: true, playback_rate: 1, recorded_at_ms: Date.now(), server_time_ms: 0,
  };
  queue = { track_id: 21, up_next: [], rest: [], chapters: null };
  requests = [];
  commands = [];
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
    expect(screen.getByText('Listening with ann')).toBeTruthy();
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

  it('can be controlled by who may', async () => {
    invite();
    joined!.can_control = true;
    vi.spyOn(window.HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLMediaElement) {
      Object.defineProperty(this, 'paused', { configurable: true, value: true });
    });
    await renderApp();
    fireEvent.click(await screen.findByRole('button', { name: "Join ann's session" }));
    await screen.findByText('Their Song');
    const pressed = () => sent('POST', '/api/shared-sessions/7/commands/').map((r) => r.body);
    fireEvent.click(await screen.findByRole('button', { name: 'Pause' }));
    expect(await screen.findByRole('button', { name: 'Play' })).toBeTruthy();
    expect(pressed()).toEqual([{ action: 'pause', value: null, track_id: 21 }]);
    // The keyboard is for the same player.
    fireEvent.keyDown(document.body, { key: ' ' });
    fireEvent.change(screen.getByLabelText('Playback speed'), { target: { value: '1.5' } });
    expect(pressed().slice(1)).toEqual([{ action: 'play', value: null, track_id: 21 }, { action: 'rate', value: 1.5, track_id: 21 }]);
    expect((screen.getByRole('slider', { name: 'Seek' }) as HTMLInputElement).disabled).toBe(false);
    for (const name of ['Shuffle', /^Repeat/]) expect(screen.queryByRole('button', { name })).toBeNull();
    // What plays is still the host's to pick.
    fireEvent.click(screen.getByText('Play mine'));
    expect(await screen.findByText(/ann decides what plays/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Leave/ }));
    await waitFor(() => expect(screen.queryByText('Their Song')).toBeNull());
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
    await screen.findByText('Listening with ann');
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
    await screen.findByText('Listening with ann');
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

  it('says on the friends page who else is in it', async () => {
    invite();
    joined!.listeners = [cat];
    await renderApp(<FriendsPage />);
    expect(await screen.findAllByText('Not listening')).toHaveLength(2);
    fireEvent.click((await screen.findAllByRole('button', { name: "Join ann's session" }))[0]);
    expect((await screen.findByText("In ann's session")).closest('li')!.textContent).toContain('cat');
    fireEvent.click(screen.getByRole('button', { name: 'Leave session' }));
    await waitFor(() => expect(screen.getAllByText('Not listening')).toHaveLength(2));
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

    hosting = { ...hosting!, members: [{ ...ann, status: 'listening', can_control: false }] };
    fireEvent.click(screen.getByRole('button', { name: 'Pause', hidden: true }));
    await waitFor(() => expect(sent('POST', '/api/shared-sessions/5/').at(-1)?.body).toMatchObject({ track_id: 11, is_playing: false }));
    expect(await screen.findByText('Listening')).toBeTruthy();
    expect(screen.getByText('ann is listening along.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'End session' }));
    expect(await screen.findByRole('button', { name: 'Start a session' })).toBeTruthy();
    expect(hosting).toBeNull();
  });

  it('says on the player who listens', async () => {
    await renderApp(<SessionSection />);
    fireEvent.click(screen.getByText('Play mine'));
    expect(screen.queryByRole('group', { name: 'Shared session' })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Start a session' }));
    const strip = within(await screen.findByRole('group', { name: 'Shared session' }));
    expect(strip.getByText('Nobody else is listening')).toBeTruthy();
    expect(strip.getByRole('link', { name: 'Manage the shared session' }).getAttribute('href')).toBe('/friends/');
    fireEvent.click(await screen.findByRole('combobox', { name: 'Add friends' }));
    fireEvent.click(screen.getByRole('option', { name: /ann/ }));
    expect(await strip.findByText('Waiting for ann')).toBeTruthy();

    const listening = (p: Person) => ({ ...p, status: 'listening' as const, can_control: false });
    const report = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pause', hidden: true }));
      fireEvent.click(screen.getByRole('button', { name: 'Play', hidden: true }));
    };
    hosting = { ...hosting!, members: [listening(ann)] };
    report();
    expect(await strip.findByText('Sharing with ann')).toBeTruthy();
    hosting = { ...hosting, members: [listening(ann), listening(cat)] };
    report();
    expect(await strip.findByText('Sharing with ann and cat')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'End session' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Shared session' })).toBeNull());
  });

  it('lets a guest control the player', async () => {
    await renderApp(<SessionSection />);
    fireEvent.click(screen.getByText('Play mine'));
    fireEvent.click(await screen.findByRole('button', { name: 'Start a session' }));
    fireEvent.click(await screen.findByRole('button', { name: 'New guests: Can listen' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Can control' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Add friends' }));
    fireEvent.click(screen.getByRole('option', { name: /ann/ }));
    expect(await screen.findByRole('button', { name: 'ann: Can control' })).toBeTruthy();
    expect(sent('PUT', '/api/shared-sessions/5/members/2/')[0].body).toEqual({ can_control: true });
    // Nobody is there to press anything.
    expect(requests.some((r) => r.url.includes('/shared-sessions/') && r.url.includes('/commands/'))).toBe(false);

    hosting = { ...hosting!, members: [{ ...ann, status: 'listening', can_control: true }] };
    const command = { id: 1, username: 'ann', value: null, track_id: 11 };
    commands = [{ ...command, action: 'pause' }, { ...command, id: 2, action: 'rate', value: 1.5 }, { ...command, id: 3, action: 'seek', value: 50, track_id: 99 }];
    fireEvent.click(screen.getByRole('button', { name: 'Pause', hidden: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Play', hidden: true }));
    expect(await screen.findByText('ann paused.')).toBeTruthy();
    expect(ownAudio().paused).toBe(true);
    expect(ownAudio().playbackRate).toBe(1.5);
    // That was for another track.
    expect(screen.queryByText('ann skipped ahead.')).toBeNull();

    // Each has a menu of its own.
    const row = within(screen.getByRole('list', { name: 'Invited friends' }));
    fireEvent.click(row.getByRole('button', { name: 'ann: Can control' }));
    fireEvent.click(await row.findByRole('button', { name: 'Can listen' }));
    expect(await screen.findByRole('button', { name: 'ann: Can listen' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'ann: Can listen' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^ann:/ })).toBeNull());
  });

  it('goes on after a reload', async () => {
    hosting = { id: 5, client: 'tab', members: [] };
    sessionStorage.setItem('ll-shared-session', JSON.stringify({ id: 5, client: 'tab' }));
    await renderApp();
    await waitFor(() => expect(sent('POST', '/api/shared-sessions/5/')[0]?.body).toMatchObject({ client: 'tab', track_id: null }));
  });

  it('says on the friends page who is in it', async () => {
    hosting = { id: 5, client: 'another', members: [{ ...ann, status: 'listening', can_control: false }, { ...cat, status: 'invited', can_control: false }] };
    await renderApp(<FriendsPage />);
    expect((await screen.findByText('In your session')).closest('li')!.textContent).toContain('ann');
    expect(screen.getByText('Not listening').closest('li')!.textContent).toContain('cat');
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
