import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Outlet } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { notifyUnauthorized, onUnauthorized } from './api/client';
import * as endpoints from './api/endpoints';
import { AuthProvider, SESSION_PROBE_TIMEOUT_MS } from './auth/AuthContext';
import { getLook, lookVersion, syncLook } from './lib/look';

vi.mock('./api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api/endpoints')>()),
  getSession: vi.fn(),
  logout: vi.fn(),
}));

// Pages and chrome are stubbed: these tests are about routing and auth.
vi.mock('./components/Layout', () => ({ default: () => <Outlet /> }));
const { stub } = vi.hoisted(() => ({
  stub: (name: string) => ({ default: () => <p>{name} page</p> }),
}));
vi.mock('./pages/DownloadsPage', () => stub('Downloads'));
vi.mock('./pages/HomePage', () => stub('Home'));
vi.mock('./pages/SearchPage', () => stub('Search'));
vi.mock('./pages/TracksPage', () => stub('Tracks'));
vi.mock('./pages/PlaylistsPage', () => stub('Playlists'));
vi.mock('./pages/EditTrackPage', () => stub('EditTrack'));
vi.mock('./pages/FocusPlayerPage', () => stub('Focus'));
vi.mock('./pages/PlaylistDetailPage', () => stub('PlaylistDetail'));
vi.mock('./pages/PlaylistFormPage', () => stub('PlaylistForm'));
vi.mock('./pages/ProfilePage', () => stub('Profile'));
vi.mock('./pages/TranscriptsPage', () => stub('Transcripts'));
vi.mock('./pages/UploadPlaylistPage', () => stub('UploadPlaylist'));
vi.mock('./pages/UploadTrackPage', () => stub('UploadTrack'));

const getSession = vi.mocked(endpoints.getSession);

function setOnline(online: boolean) {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => online });
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider>
        <App />
      </AuthProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
  setOnline(true);
});
afterEach(() => {
  // Unmount: a mounted AuthProvider would also answer the next test's events.
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('signed out', () => {
  it('asks for the login when the server cannot be reached, and says so', async () => {
    getSession.mockRejectedValue(new TypeError('Failed to fetch'));
    setOnline(false);
    renderAt('/downloads/');
    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/Can't reach the server/);
  });

  it('sends a logged-out user to /login/ while online', async () => {
    getSession.mockResolvedValue({ authenticated: false, user: null });
    renderAt('/downloads/');
    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeTruthy();
  });

  it('keeps the cached user on an offline launch', async () => {
    localStorage.setItem('ll-user', JSON.stringify({ id: 1, username: 'u' }));
    getSession.mockRejectedValue(new TypeError('Failed to fetch'));
    setOnline(false);
    renderAt('/playlists/');
    expect(await screen.findByText('Playlists page')).toBeTruthy();
  });
});

describe('tabs and sessions', () => {
  const jane = { id: 1, username: 'jane' };
  const signedIn = { authenticated: true, user: jane };
  const signedOut = { authenticated: false, user: null };

  it('signs this tab out when another one did', async () => {
    getSession.mockResolvedValue(signedIn);
    renderAt('/playlists/');
    expect(await screen.findByText('Playlists page')).toBeTruthy();
    getSession.mockResolvedValue(signedOut);
    localStorage.removeItem('ll-user');
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'll-user', newValue: null })));
    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeTruthy();
  });

  it('asks for the login, not Downloads, when the server is back and says no', async () => {
    localStorage.setItem('ll-user', JSON.stringify(jane));
    getSession.mockRejectedValue(new TypeError('Failed to fetch'));
    renderAt('/playlists/');
    expect(await screen.findByText('Playlists page')).toBeTruthy();
    act(() => notifyUnauthorized());
    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeTruthy();
  });

  it('ends the session left open by logging out offline, instead of logging back in', async () => {
    localStorage.setItem('ll-logout', '1');
    getSession.mockResolvedValueOnce(signedIn).mockResolvedValue(signedOut);
    renderAt('/playlists/');
    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeTruthy();
    expect(endpoints.logout).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('ll-logout')).toBeNull();
    expect(localStorage.getItem('ll-user')).toBeNull();
  });

  it("does not show the last user's look to nobody", async () => {
    syncLook({ ...jane, appearance: { theme: 'black' } }, lookVersion());
    expect(getLook().theme).toBe('black');
    getSession.mockRejectedValue(new TypeError('Failed to fetch'));
    setOnline(false);
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeTruthy();
    expect(getLook().theme).toBe('system');
  });
});

describe('session probe', () => {
  it('gives up on a probe that never answers and starts with the cached user', async () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem('ll-user', JSON.stringify({ id: 1, username: 'u' }));
      let signal: AbortSignal | undefined;
      getSession.mockImplementation((opts) => {
        signal = opts?.signal;
        return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
      });
      renderAt('/playlists/');
      expect(screen.queryByText('Playlists page')).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SESSION_PROBE_TIMEOUT_MS);
      });
      expect(signal?.aborted).toBe(true);
      expect(screen.getByText('Playlists page')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('probes again when the browser comes back online', async () => {
    getSession.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    setOnline(false);
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeTruthy();

    getSession.mockResolvedValue({ authenticated: true, user: { id: 1, username: 'u' } });
    setOnline(true);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() => expect(getSession).toHaveBeenCalledTimes(2));
  });
});

describe('login ?next=', () => {
  beforeEach(() => getSession.mockResolvedValue({ authenticated: true, user: { id: 1, username: 'u' } }));

  it('follows a same-site SPA path', async () => {
    renderAt('/login/?next=%2Fplaylists%2F');
    expect(await screen.findByText('Playlists page')).toBeTruthy();
  });

  it('goes home for paths that would resolve off-site', async () => {
    for (const next of ['/%5Cevil.com', '/%09/evil.com', '//evil.com']) {
      const { unmount } = renderAt(`/login/?next=${next}`);
      expect(await screen.findByText('Home page')).toBeTruthy();
      unmount();
    }
  });
});

describe('playback sync requests', () => {
  it('do not log the app out on a 401 (which would stop the audio)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'Authentication required' }), { status: 401 })),
    );
    const listener = vi.fn();
    const off = onUnauthorized(listener);
    await expect(endpoints.getPlayback()).rejects.toMatchObject({ status: 401 });
    await expect(
      endpoints.postPlayback({ track_id: 1, position: 3, recorded_at: 1, podcast_only: true }, { keepalive: true }),
    ).rejects.toMatchObject({ status: 401 });
    expect(listener).not.toHaveBeenCalled();

    // Other requests still report an expired session.
    await expect(endpoints.listBookmarks()).rejects.toMatchObject({ status: 401 });
    await waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
    off();
  });
});

describe('the old track list address', () => {
  beforeEach(() => getSession.mockResolvedValue({ authenticated: true, user: { id: 1, username: 'u' } }));

  it('shows home, but still leads bookmarked filters to the tracks page', async () => {
    const { unmount } = renderAt('/');
    expect(await screen.findByText('Home page')).toBeTruthy();
    unmount();
    renderAt('/?artist=The+Band&page=2');
    expect(await screen.findByText('Tracks page')).toBeTruthy();
  });
});
