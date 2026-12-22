import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HomeFeed, Track } from '../api/types';
import { AuthProvider } from '../auth/AuthContext';
import { PlayerProvider } from '../player/PlayerProvider';
import HomePage from './HomePage';

vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  getHome: vi.fn(),
  getSession: vi.fn(async () => ({ authenticated: true, user: { id: 1, username: 'u' } })),
  getPlayback: vi.fn(async () => ({ state: null, server_time_ms: Date.now() })),
}));

import { getHome } from '../api/endpoints';

const empty: HomeFeed = {
  continue_listening: [],
  recent_playlists: [],
  audiobooks: [],
  new_episodes: [],
  recent_songs: [],
  new_playlists: [],
};
const chapter: Track = {
  id: 3,
  name: 'Chapter 3',
  artist: 'Jane Austen',
  type: 'audiobook',
  duration: 1200,
  file_size: 0,
  icon_url: null,
  stream_url: '/track/3/stream/',
  download_url: null,
  position: 600,
  position_recorded_at_ms: 1,
  last_played: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  transcript_status: 'none',
  is_owner: true,
};

const renderHome = () =>
  render(
    <MemoryRouter>
      <AuthProvider>
        <PlayerProvider>
          <HomePage />
        </PlayerProvider>
      </AuthProvider>
    </MemoryRouter>,
  );

afterEach(() => {
  cleanup();
  vi.mocked(getHome).mockReset();
});

describe('HomePage', () => {
  it('offers to carry on with a book, by its title, chapter and time left', async () => {
    vi.mocked(getHome).mockResolvedValue({
      ...empty,
      continue_listening: [
        {
          track: chapter,
          playlist: { id: 4, name: 'Emma' },
          image_url: null,
          book: { chapter: 3, chapter_count: 10, elapsed: 3000, duration: 12000 },
        },
      ],
    });
    renderHome();
    expect((await screen.findByText('Emma')).getAttribute('href')).toBe('/playlists/4/');
    expect(screen.getByText('Chapter 3 · 2 hr 30 min left')).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('25');
    expect(screen.getByRole('button', { name: 'Play Emma' })).toBeTruthy();
  });

  it('introduces an empty library, and points to Downloads when it cannot load', async () => {
    vi.mocked(getHome).mockResolvedValue(empty);
    const { unmount } = renderHome();
    expect(await screen.findByText('Your library is empty')).toBeTruthy();
    unmount();
    vi.mocked(getHome).mockRejectedValue(new TypeError('Failed to fetch'));
    renderHome();
    expect((await screen.findByText('Downloads')).getAttribute('href')).toBe('/downloads/');
  });
});
