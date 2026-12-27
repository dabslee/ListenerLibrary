import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { deleteAvatar, uploadAvatar } from '../api/endpoints';
import { AuthProvider } from '../auth/AuthContext';
import { ToastProvider } from '../components/Toasts';
import { cropStyle, moveCrop, wholeCrop, zoomCrop } from '../lib/crop';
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
  const user = (avatar_url: string | null) => ({ user: { id: 1, username: 'jane', avatar_url, avatar_color: '#1a6fb0' } });
  const context = { drawImage: vi.fn() };
  beforeEach(() => {
    // jsdom neither loads pictures nor draws.
    URL.createObjectURL = vi.fn(() => 'blob:picked');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done, type) => done(new Blob(['cropped'], { type })));
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(2000);
    vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(1000);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const pick = async () => {
    fireEvent.change(document.getElementById('id_avatar')!, { target: { files: [new File(['x'], 'me.png', { type: 'image/png' })] } });
    await screen.findByRole('dialog');
    return document.querySelector<HTMLImageElement>('.crop-frame img')!;
  };
  const saveButton = () => within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' });
  /** The square of the picture that was saved: x, y, width, height. */
  const kept = () => context.drawImage.mock.lastCall!.slice(1, 5);

  it('can be added and removed', async () => {
    vi.mocked(uploadAvatar).mockResolvedValue(user('/media/avatars/a.webp'));
    vi.mocked(deleteAvatar).mockResolvedValue(user(null));
    renderPage(<ProfilePage />);
    await screen.findByText('Add a picture');
    fireEvent.load(await pick());
    fireEvent.click(saveButton());
    await screen.findByText('Change picture');
    // The middle of it, as it was left alone.
    expect(kept()).toEqual([500, 0, 1000, 1000]);
    expect(vi.mocked(uploadAvatar).mock.lastCall![0].type).toBe('image/webp');
    expect(document.querySelector('.avatar img')?.getAttribute('src')).toBe('/media/avatars/a.webp');
    fireEvent.click(screen.getByText('Remove'));
    await screen.findByText('Add a picture');
    const avatar = document.querySelector<HTMLElement>('.avatar')!;
    expect(avatar.textContent).toBe('J');
    expect(avatar.style.background).toBe('rgb(26, 111, 176)');
  });

  it('is zoomed and moved before it is saved', async () => {
    vi.mocked(uploadAvatar).mockResolvedValue(user('/media/avatars/a.webp'));
    renderPage(<ProfilePage />);
    await screen.findByText('Add a picture');
    fireEvent.load(await pick());
    fireEvent.change(screen.getByRole('slider', { name: 'Zoom' }), { target: { value: '2' } });
    const frame = document.querySelector<HTMLElement>('.crop-frame')!;
    // Each a twentieth of the 500 pixels that show.
    fireEvent.keyDown(frame, { key: 'ArrowRight' });
    fireEvent.keyDown(frame, { key: 'ArrowRight' });
    // As far up as it goes.
    for (let i = 0; i < 20; i++) fireEvent.keyDown(frame, { key: 'ArrowUp' });
    fireEvent.click(saveButton());
    await screen.findByText('Change picture');
    expect(kept()).toEqual([800, 0, 500, 500]);
  });

  it('says why one was refused, and keeps the dialog', async () => {
    vi.mocked(uploadAvatar).mockRejectedValue(new ApiError(400, 'Choose a picture under 10 MB.'));
    renderPage(<ProfilePage />);
    await screen.findByText('Add a picture');
    fireEvent.load(await pick());
    fireEvent.click(saveButton());
    expect(await screen.findByText('Choose a picture under 10 MB.')).toBeTruthy();
    expect(saveButton()).toBeTruthy();
    expect(screen.getByText('Add a picture')).toBeTruthy();
  });

  it('says when the browser cannot open one', async () => {
    renderPage(<ProfilePage />);
    await screen.findByText('Add a picture');
    fireEvent.error(await pick());
    expect(await screen.findByText("This picture can't be opened. Try another one.")).toBeTruthy();
    expect(uploadAvatar).not.toHaveBeenCalled();
  });
});

describe('crop', () => {
  const size = { width: 2000, height: 1000 };

  it('never leaves a part of the frame empty', () => {
    expect(moveCrop(size, wholeCrop(size), 0.25, 0.25)).toEqual({ zoom: 1, x: 750, y: 500 });
    expect(moveCrop(size, wholeCrop(size), 9, 9)).toEqual({ zoom: 1, x: 500, y: 500 });
    expect(zoomCrop(size, { zoom: 4, x: 1900, y: 100 }, 1)).toEqual({ zoom: 1, x: 1500, y: 500 });
    expect(zoomCrop(size, wholeCrop(size), 99).zoom).toBe(5);
  });

  it('zooms into what is pointed at', () => {
    // The right edge of the frame, at 1500, stays the right edge.
    expect(zoomCrop(size, wholeCrop(size), 2, 0.5, 0)).toEqual({ zoom: 2, x: 1250, y: 500 });
    expect(cropStyle(size, { zoom: 2, x: 1250, y: 500 })).toEqual({ width: '400%', height: '200%', left: '-200%', top: '-50%' });
  });
});

describe('AppearancePage', () => {
  it('applies what is picked at once, and resets', async () => {
    renderPage(<AppearancePage />);
    await screen.findByText('Colors');
    expect((screen.getByText('Reset') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('radio', { name: 'Raised' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Teal' }));
    expect(document.documentElement.dataset.button).toBe('raised');
    expect(getLook().accent).toBe('#0d9aa8');

    // Only a background can show through.
    expect(screen.queryByLabelText('Transparent panels')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Dots' }));
    fireEvent.click(screen.getByLabelText('Transparent panels'));
    expect(document.documentElement.dataset.surface).toBe('glass');

    fireEvent.click(screen.getByText('Reset'));
    expect(getLook()).toEqual({ ...DEFAULT_LOOK, theme: 'light' });
  });
});
