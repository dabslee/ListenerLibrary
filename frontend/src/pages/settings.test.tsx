import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { deleteAvatar, uploadAvatar } from '../api/endpoints';
import { AuthProvider } from '../auth/AuthContext';
import { ToastProvider } from '../components/Toasts';
import { DEFAULT_LOOK, getLook, resetLook } from '../lib/look';
import { PlayerProvider } from '../player/PlayerProvider';
import AppearancePage from './AppearancePage';
import ProfilePage from './ProfilePage';

vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  getSession: vi.fn(async () => ({ authenticated: true, user: { id: 1, username: 'jane', avatar_url: null, appearance: { theme: 'light' } } })),
  getPlayback: vi.fn(async () => ({ state: null, server_time_ms: Date.now() })),
  getProfile: vi.fn(async () => {
    throw new Error('offline');
  }),
  uploadAvatar: vi.fn(),
  deleteAvatar: vi.fn(),
  putAppearance: vi.fn(async () => ({ success: true })),
}));

const renderPage = (page: React.ReactNode) =>
  render(
    <MemoryRouter>
      <ToastProvider>
        <AuthProvider>
          <PlayerProvider>{page}</PlayerProvider>
        </AuthProvider>
      </ToastProvider>
    </MemoryRouter>,
  );

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  resetLook();
});

describe('profile picture', () => {
  const pick = () =>
    fireEvent.change(document.getElementById('id_avatar')!, { target: { files: [new File(['x'], 'me.png', { type: 'image/png' })] } });
  const user = (avatar_url: string | null) => ({ user: { id: 1, username: 'jane', avatar_url } });

  it('can be added and removed', async () => {
    vi.mocked(uploadAvatar).mockResolvedValue(user('/media/avatars/a.webp'));
    vi.mocked(deleteAvatar).mockResolvedValue(user(null));
    renderPage(<ProfilePage />);
    await screen.findByText('Add a picture');
    pick();
    await screen.findByText('Change picture');
    expect(document.querySelector('.avatar img')?.getAttribute('src')).toBe('/media/avatars/a.webp');
    fireEvent.click(screen.getByText('Remove'));
    await screen.findByText('Add a picture');
    expect(document.querySelector('.avatar')?.textContent).toBe('j');
  });

  it('says why one was refused', async () => {
    vi.mocked(uploadAvatar).mockRejectedValue(new ApiError(400, 'Choose a picture under 10 MB.'));
    renderPage(<ProfilePage />);
    await screen.findByText('Add a picture');
    pick();
    expect(await screen.findByText('Choose a picture under 10 MB.')).toBeTruthy();
    expect(screen.getByText('Add a picture')).toBeTruthy();
  });
});

describe('AppearancePage', () => {
  it('applies what is picked at once, and resets', async () => {
    renderPage(<AppearancePage />);
    await screen.findByText('Looks');
    expect((screen.getByRole('radio', { name: 'Classic' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByText('Reset') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('radio', { name: 'Raised' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Teal' }));
    expect(document.documentElement.dataset.button).toBe('raised');
    expect(getLook().accent).toBe('#0d9aa8');
    expect((screen.getByRole('radio', { name: 'Classic' }) as HTMLInputElement).checked).toBe(false);

    fireEvent.click(screen.getByRole('radio', { name: 'Paperback' }));
    expect(document.documentElement.dataset.theme).toBe('sepia');
    expect(getLook().font).toBe('literata');

    fireEvent.click(screen.getByText('Reset'));
    expect(getLook()).toEqual({ ...DEFAULT_LOOK, theme: 'light' });
  });
});
