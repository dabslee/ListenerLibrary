// Smoke test: the provider, player bar and full-screen page render and react
// to playback actions. jsdom has no media playback, so the element's
// play/pause/load are stubbed to fire the events a browser would.

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { AuthProvider } from '../auth/AuthContext';
import { ToastProvider } from '../components/Toasts';
import TrackRow from '../components/tracks/TrackRow';
import type { Track } from '../api/types';
import FocusPlayerPage from '../pages/FocusPlayerPage';
import { usePlayer, type PlayableTrack } from './context';
import PlayerBar from './PlayerBar';
import { PlayerProvider } from './PlayerProvider';

const song: PlayableTrack = {
  id: 11,
  name: 'First Song',
  artist: 'The Band',
  type: 'song',
  duration: 200,
  icon_url: null,
  stream_url: '/track/11/stream/',
};
const other: PlayableTrack = { ...song, id: 12, name: 'Second Song', stream_url: '/track/12/stream/' };

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

const posts: Array<Record<string, unknown>> = [];
let segments: unknown = { status: 'unavailable' };

beforeEach(() => {
  posts.length = 0;
  segments = { status: 'unavailable' };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/session/')) return json({ authenticated: true, user: { id: 1, username: 'me' } });
      if (url.startsWith('/api/playback/') && init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        return json({ status: 'success', applied_state: true, applied_podcast: false, state: null, server_time_ms: Date.now() });
      }
      if (url.startsWith('/api/playback/')) return json({ state: null, server_time_ms: Date.now() });
      if (url.includes('/transcript/segments/')) return json(segments);
      return json({ error: 'not found' }, 404);
    }),
  );
  const proto = window.HTMLMediaElement.prototype;
  vi.spyOn(proto, 'load').mockImplementation(() => {});
  vi.spyOn(proto, 'readyState', 'get').mockReturnValue(4); // HAVE_ENOUGH_DATA
  vi.spyOn(proto, 'play').mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { configurable: true, value: false });
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  });
  vi.spyOn(proto, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { configurable: true, value: true });
    this.dispatchEvent(new Event('pause'));
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Controls() {
  const player = usePlayer();
  return (
    <>
      <button onClick={() => player.playTrack(song)}>play song</button>
      <button onClick={() => player.playPlaylist({ id: 5, name: 'Mix' }, [song, other], 0)}>play mix</button>
      <button
        onClick={() =>
          player.playPlaylist({ id: 6, name: 'Book' }, [song, other].map((t) => ({ ...t, id: t.id + 10, type: 'audiobook' as const })), 0)
        }
      >
        play book
      </button>
    </>
  );
}

const songTrack: Track = {
  ...song,
  file_size: 0,
  download_url: null,
  position: 0,
  position_recorded_at_ms: 0,
  last_played: null,
  updated_at: '2026-01-01T00:00:00Z',
  transcript_status: 'none',
  is_owner: true,
};

function renderApp(page: 'bar' | 'focus' | 'row') {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <AuthProvider>
          <PlayerProvider>
            <Controls />
            {page === 'focus' ? <FocusPlayerPage /> : <PlayerBar />}
            {page === 'row' && <TrackRow track={songTrack} menu={false} />}
          </PlayerProvider>
        </AuthProvider>
      </ToastProvider>
    </MemoryRouter>,
  );
}

describe('PlayerProvider', () => {
  it('starts empty, then shows and reports a played track', async () => {
    renderApp('bar');
    expect(screen.getByText('No track selected')).toBeTruthy();
    // Let the session probe and restore settle.
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).startsWith('/api/playback/'))).toBe(true));

    fireEvent.click(screen.getByText('play song'));
    expect(screen.getByText('First Song')).toBeTruthy();
    // The artist links to the Tracks page filtered to that artist.
    expect(screen.getByText('The Band').closest('a')?.getAttribute('href')).toBe('/tracks/?artist=The+Band');
    expect(document.title).toBe('First Song - The Band');
    expect(document.querySelector('#play-pause-btn i')?.className).toBe('fas fa-pause');
    // No playlist: no prev/next/shuffle.
    expect(document.getElementById('next-track-btn')).toBeNull();

    await waitFor(() => expect(posts.length).toBeGreaterThan(0));
    expect(posts.at(-1)).toMatchObject({ track_id: 11, is_playing: true, playlist_id: null, device_name: expect.any(String) });
    expect(typeof posts.at(-1)?.device_id).toBe('string');
  });

  it('leaves mediaSession.playbackState alone, which costs iOS its skip buttons', () => {
    const mediaSession = { metadata: null, playbackState: 'none', setActionHandler: vi.fn() };
    Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: mediaSession });
    vi.stubGlobal('MediaMetadata', class {});
    try {
      renderApp('bar');
      fireEvent.click(screen.getByText('play book'));
      expect(mediaSession.setActionHandler).toHaveBeenCalledWith('seekforward', expect.any(Function));
      expect(mediaSession.playbackState).toBe('none');
      fireEvent.click(document.getElementById('play-pause-btn')!);
      expect(mediaSession.playbackState).toBe('none');
    } finally {
      cleanup();
      delete (navigator as unknown as Record<string, unknown>).mediaSession;
    }
  });

  it('steps through a playlist queue', async () => {
    renderApp('bar');
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(1));
    fireEvent.click(screen.getByText('play mix'));
    expect(screen.getByText('Mix')).toBeTruthy();
    const next = document.getElementById('next-track-btn') as HTMLButtonElement;
    const prev = document.getElementById('prev-track-btn') as HTMLButtonElement;
    // On the first song it goes back to its start.
    expect(prev.disabled).toBe(false);
    act(() => next.click());
    expect(screen.getByText('Second Song')).toBeTruthy();
    expect(next.disabled).toBe(true);
    act(() => prev.click());
    expect(screen.getByText('First Song')).toBeTruthy();
  });

  it('pauses on the play/pause button and renders the full-screen page', async () => {
    renderApp('focus');
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(1));
    fireEvent.click(screen.getByText('play song'));
    expect(screen.getByRole('heading', { name: 'First Song' })).toBeTruthy();
    expect(screen.getByText('The Band').closest('a')?.getAttribute('href')).toBe('/tracks/?artist=The+Band');
    fireEvent.click(document.getElementById('play-pause-btn')!);
    expect(document.querySelector('#play-pause-btn i')?.className).toBe('fas fa-play');
    // The transcript is unavailable, so its panel stays hidden.
    await waitFor(() =>
      expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes('/transcript/segments/'))).toBe(true),
    );
    expect(document.getElementById('transcript-container')).toBeNull();
  });

  it('follows the transcript, and Space on a line seeks there without toggling playback', async () => {
    segments = {
      status: 'success',
      transcript: [
        { start: 0, end: 5, text: 'Hello there' },
        { start: 5, end: 10, text: 'General Kenobi' },
      ],
    };
    // jsdom has no element scrolling; the panel follows the active line with it.
    const scrollTo = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: scrollTo });
    renderApp('focus');
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(1));
    const audio = document.getElementById('audio-player') as HTMLAudioElement;
    let time = 0;
    Object.defineProperty(audio, 'currentTime', {
      configurable: true,
      get: () => time,
      set: (v: number) => {
        time = v;
      },
    });
    fireEvent.click(screen.getByText('play song'));
    const first = await screen.findByText('Hello there');
    const second = screen.getByText('General Kenobi');
    // Let the start position settle, then play into the second line.
    await act(async () => {});
    act(() => {
      time = 6;
      audio.dispatchEvent(new Event('timeupdate'));
    });
    await waitFor(() => expect(second.className).toContain('active'));
    expect(first.className).toContain('past');
    expect(scrollTo).toHaveBeenCalled();

    first.focus();
    fireEvent.keyDown(first, { key: ' ' });
    expect(time).toBe(0);
    expect(audio.paused).toBe(false);
    expect(document.querySelector('#play-pause-btn i')?.className).toBe('fas fa-pause');
    delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
  });

  it('stops following the transcript only when the listener actually scrolls it', async () => {
    segments = {
      status: 'success',
      transcript: [
        { start: 0, end: 5, text: 'Hello there' },
        { start: 5, end: 10, text: 'General Kenobi' },
      ],
    };
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
    renderApp('focus');
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(1));
    fireEvent.click(screen.getByText('play song'));
    await screen.findByText('Hello there');
    const content = document.getElementById('transcript-content')!;
    const touch = { identifier: 0, clientX: 10, clientY: 10 };
    const finger = { touches: [touch], changedTouches: [touch] };
    const jumpButton = () => document.getElementById('scroll-to-current-btn');

    // A tap that isn't quite still, or dragging the sheet down from the top:
    // the finger moves, the text doesn't.
    fireEvent.touchStart(content, finger);
    fireEvent.touchMove(content, finger);
    fireEvent.scroll(content);
    fireEvent.touchEnd(content, finger);
    expect(jumpButton()).toBeNull();

    // A wheel nudge that scrolls a few pixels is not enough either.
    fireEvent.wheel(content);
    content.scrollTop = 10;
    fireEvent.scroll(content);
    expect(jumpButton()).toBeNull();

    // Really scrolling it with a finger stops following.
    fireEvent.touchStart(content, finger);
    content.scrollTop = 200;
    fireEvent.scroll(content);
    expect(jumpButton()).not.toBeNull();

    fireEvent.click(jumpButton()!);
    expect(jumpButton()).toBeNull();
    delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
  });

  it('catches the transcript up after the phone was locked, even mid-touch', async () => {
    segments = {
      status: 'success',
      transcript: [
        { start: 0, end: 5, text: 'Hello there' },
        { start: 5, end: 10, text: 'General Kenobi' },
      ],
    };
    const scrollTo = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: scrollTo });
    let visibility: DocumentVisibilityState = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    renderApp('focus');
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(1));
    const audio = document.getElementById('audio-player') as HTMLAudioElement;
    let time = 0;
    Object.defineProperty(audio, 'currentTime', { configurable: true, get: () => time, set: (v: number) => { time = v; } });
    fireEvent.click(screen.getByText('play song'));
    await screen.findByText('Hello there');
    await act(async () => {});
    const content = document.getElementById('transcript-content')!;
    const touch = { identifier: 0, clientX: 10, clientY: 10 };
    const finger = { touches: [touch], changedTouches: [touch] };

    // A finger goes down, then the phone locks: no touchend ever arrives.
    fireEvent.touchStart(content, finger);
    act(() => {
      visibility = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
      time = 6;
      audio.dispatchEvent(new Event('timeupdate'));
    });
    await waitFor(() => expect(screen.getByText('General Kenobi').className).toContain('active'));

    // Unlocking jumps straight to the current line, and following goes on.
    scrollTo.mockClear();
    act(() => {
      visibility = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'auto' }));
    expect(document.getElementById('scroll-to-current-btn')).toBeNull();
    delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
    delete (document as unknown as Record<string, unknown>).visibilityState;
  });

  it('plays a row on click, then plays/pauses it on click, Enter and Space', async () => {
    renderApp('row');
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(1));
    const play = vi.mocked(window.HTMLMediaElement.prototype.play);
    const row = screen.getByTestId('track-item-11').querySelector<HTMLElement>('[role="button"]')!;
    fireEvent.click(row);
    row.focus();
    expect(document.querySelector('#play-pause-btn i')?.className).toBe('fas fa-pause');
    const plays = play.mock.calls.length;

    fireEvent.keyDown(row, { key: ' ' });
    expect(document.querySelector('#play-pause-btn i')?.className).toBe('fas fa-play');
    fireEvent.keyDown(row, { key: ' ' });
    expect(document.querySelector('#play-pause-btn i')?.className).toBe('fas fa-pause');
    // Toggled, not restarted: no new track load.
    expect(play.mock.calls.length).toBe(plays + 1);

    fireEvent.keyDown(row, { key: 'Enter' });
    expect(document.querySelector('#play-pause-btn i')?.className).toBe('fas fa-play');
    fireEvent.click(row);
    expect(document.querySelector('#play-pause-btn i')?.className).toBe('fas fa-pause');
    expect(play.mock.calls.length).toBe(plays + 2);
  });

  it('gives spoken audio 15-second skips and the time left, and songs shuffle and repeat', async () => {
    renderApp('bar');
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(1));
    fireEvent.click(screen.getByText('play mix'));
    expect(document.getElementById('shuffle-btn')).toBeTruthy();
    expect(document.getElementById('repeat-btn')).toBeTruthy();
    expect(document.getElementById('skip-back-btn')).toBeNull();
    expect(document.getElementById('duration')?.textContent).toBe('3:20');

    fireEvent.click(screen.getByText('play book'));
    expect(document.getElementById('shuffle-btn')).toBeNull();
    expect(document.getElementById('skip-back-btn')).toBeTruthy();
    expect(document.getElementById('next-track-btn')).toBeTruthy();
    expect(document.getElementById('duration')?.textContent).toBe('-3:20');
  });

  it('previews a drag on the seek bar and jumps only on release', async () => {
    renderApp('bar');
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(1));
    fireEvent.click(screen.getByText('play song'));
    await act(async () => {});
    const audio = document.getElementById('audio-player') as HTMLAudioElement;
    const seekBar = document.getElementById('seek-bar') as HTMLInputElement;
    fireEvent.input(seekBar, { target: { value: '120' } });
    expect(document.getElementById('current-time')?.textContent).toBe('2:00');
    expect(audio.currentTime).toBe(0);
    fireEvent.pointerUp(seekBar);
    expect(audio.currentTime).toBe(120);
  });
});
