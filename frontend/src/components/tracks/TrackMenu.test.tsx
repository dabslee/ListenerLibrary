import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../../api/types';
import { PlayerActionsContext, type PlayerActions } from '../../player/context';
import { ToastProvider } from '../Toasts';
import TrackMenu from './TrackMenu';

vi.mock('../../api/endpoints', () => ({
  togglePlaylistTrack: vi.fn(),
  deleteTrack: vi.fn(),
}));

import { togglePlaylistTrack } from '../../api/endpoints';

const track: Track = {
  id: 5,
  name: 'Song',
  artist: null,
  type: 'song',
  duration: 100,
  file_size: 0,
  icon_url: null,
  stream_url: '/track/5/stream/',
  download_url: null,
  position: 0,
  position_recorded_at_ms: 0,
  last_played: null,
  updated_at: '2026-01-01T00:00:00Z',
  transcript_status: 'none',
  is_owner: true,
  playlist_ids: [],
};

const enqueue = vi.fn();
const refreshPlaylist = vi.fn();
const actions = { enqueue, refreshPlaylist } as unknown as PlayerActions;

const offline = { status: 'none' as const, fraction: null, save: async () => {}, remove: async () => {} };

// A closing dialog's transition ends on a timer that needs the document.
afterAll(() => new Promise((resolve) => setTimeout(resolve, 500)));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('TrackMenu playlist toggles', () => {
  it('ignores clicks on a playlist while its toggle is in flight', async () => {
    let answer!: (v: { status: string; action: 'added' | 'removed'; message: string }) => void;
    vi.mocked(togglePlaylistTrack).mockImplementation(
      () => new Promise((resolve) => (answer = resolve)) as ReturnType<typeof togglePlaylistTrack>,
    );
    const onTrackChange = vi.fn();
    render(
      <MemoryRouter>
        <ToastProvider>
          <PlayerActionsContext.Provider value={actions}>
            <TrackMenu track={track} offline={offline} playlists={[{ id: 9, name: 'Mix' }]} onTrackChange={onTrackChange} />
          </PlayerActionsContext.Provider>
        </ToastProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId('kebab-menu-5'));
    const button = await screen.findByRole('button', { name: /Mix/ });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(togglePlaylistTrack).toHaveBeenCalledTimes(1);
    // Marked rather than disabled, so the keyboard focus stays on it.
    expect(button.getAttribute('aria-disabled')).toBe('true');

    await act(async () => answer({ status: 'success', action: 'added', message: 'Added' }));
    expect(button.getAttribute('aria-disabled')).toBeNull();
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(refreshPlaylist).toHaveBeenCalledWith(9);
    expect(onTrackChange).toHaveBeenCalledWith(expect.objectContaining({ id: 5, playlist_ids: [9] }));
  });
});

describe('TrackMenu queue actions', () => {
  it('queues the track next or last', async () => {
    render(
      <MemoryRouter>
        <ToastProvider>
          <PlayerActionsContext.Provider value={actions}>
            <TrackMenu track={track} offline={offline} />
          </PlayerActionsContext.Provider>
        </ToastProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId('kebab-menu-5'));
    fireEvent.click(await screen.findByRole('button', { name: /Play next/ }));
    expect(enqueue).toHaveBeenCalledWith(track, 'next');
    fireEvent.click(screen.getByTestId('kebab-menu-5'));
    fireEvent.click(await screen.findByRole('button', { name: /Add to queue/ }));
    expect(enqueue).toHaveBeenLastCalledWith(track, 'last');
  });
});
