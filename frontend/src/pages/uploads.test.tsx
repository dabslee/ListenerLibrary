import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import * as endpoints from '../api/endpoints';
import type { LibraryInfo, Track } from '../api/types';
import { ToastProvider } from '../components/Toasts';
import * as mp4Tags from '../lib/mp4Tags';
import * as upload from '../lib/upload';
import UploadPlaylistPage from './UploadPlaylistPage';
import UploadTrackPage from './UploadTrackPage';

vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  getLibrary: vi.fn(),
}));
vi.mock('../player/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../player/context')>()),
  usePlayerActions: () => ({ refreshPlaylist: vi.fn() }),
}));
vi.mock('../lib/upload', () => ({ uploadWithProgress: vi.fn() }));
vi.mock('../lib/mp4Tags', () => ({ readMp4Tags: vi.fn() }));

const getLibrary = vi.mocked(endpoints.getLibrary);
const uploadWithProgress = vi.mocked(upload.uploadWithProgress);
const readMp4Tags = vi.mocked(mp4Tags.readMp4Tags);

const library: LibraryInfo = {
  artists: [],
  // The API lists them by id; the checklist shows them by name.
  playlists: [
    { id: 1, name: 'Zebra' },
    { id: 2, name: 'audiobooks' },
    { id: 3, name: 'Mixes' },
  ],
  storage: { usage: 0, limit: 1, percentage: 0 },
};

function uploadedTrack(playlistIds: number[]): { track: Track } {
  return {
    track: {
      id: 9,
      name: 'New',
      artist: null,
      type: 'song',
      duration: 0,
      file_size: 0,
      icon_url: null,
      stream_url: '/track/9/stream/',
      download_url: null,
      position: 0,
      position_recorded_at_ms: 0,
      last_played: null,
      updated_at: '2026-12-15T00:00:00Z',
      transcript_status: 'none',
      is_owner: true,
      playlist_ids: playlistIds,
    },
  };
}

function renderAt(path: string) {
  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/tracks/" element={<p>tracks page</p>} />
          <Route path="/upload/" element={<UploadTrackPage />} />
          <Route path="/playlists/" element={<p>playlists page</p>} />
          <Route path="/playlists/upload/" element={<UploadPlaylistPage />} />
          <Route path="/playlists/:id/" element={<p>playlist detail page</p>} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  );
}

function checkboxes(): HTMLInputElement[] {
  return Array.from(document.querySelectorAll<HTMLInputElement>('input[name="playlists"]'));
}

function submit() {
  fireEvent.submit(document.getElementById('upload-form')!);
}

function sentForm(): FormData {
  return uploadWithProgress.mock.calls[0][1];
}

beforeEach(() => {
  getLibrary.mockResolvedValue(library);
  readMp4Tags.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('UploadTrackPage playlists checklist', () => {
  it('lists the user’s playlists by name and sends the checked ones', async () => {
    uploadWithProgress.mockResolvedValue(uploadedTrack([3, 1]));
    renderAt('/upload/');
    await screen.findByText('Add to playlists');
    expect(checkboxes().map((c) => c.labels?.[0].textContent)).toEqual(['audiobooks', 'Mixes', 'Zebra']);
    expect(checkboxes().every((c) => !c.checked)).toBe(true);

    fireEvent.click(screen.getByLabelText('Zebra'));
    fireEvent.click(screen.getByLabelText('Mixes'));
    submit();
    await screen.findByText('tracks page');
    expect(uploadWithProgress.mock.calls[0][0]).toBe('/api/tracks/');
    expect(sentForm().getAll('playlists')).toEqual(['3', '1']);
  });

  it('sends no playlists when none are checked', async () => {
    uploadWithProgress.mockResolvedValue(uploadedTrack([]));
    renderAt('/upload/');
    await screen.findByText('Add to playlists');
    submit();
    await screen.findByText('tracks page');
    expect(sentForm().getAll('playlists')).toEqual([]);
  });

  it('preselects the playlist it was opened from and returns there', async () => {
    uploadWithProgress.mockResolvedValue(uploadedTrack([2]));
    renderAt('/upload/?playlist=2');
    await waitFor(() => expect((screen.getByLabelText('audiobooks') as HTMLInputElement).checked).toBe(true));
    expect(checkboxes().filter((c) => c.checked)).toHaveLength(1);
    submit();
    await screen.findByText('playlist detail page');
    expect(sentForm().getAll('playlists')).toEqual(['2']);
  });

  it('goes to the track list if the originating playlist was unchecked', async () => {
    uploadWithProgress.mockResolvedValue(uploadedTrack([]));
    renderAt('/upload/?playlist=2');
    await waitFor(() => expect((screen.getByLabelText('audiobooks') as HTMLInputElement).checked).toBe(true));
    fireEvent.click(screen.getByLabelText('audiobooks'));
    submit();
    await screen.findByText('tracks page');
  });

  it('ignores a playlist parameter that is not one of the user’s playlists', async () => {
    renderAt('/upload/?playlist=77');
    await screen.findByText('Add to playlists');
    expect(checkboxes().some((c) => c.checked)).toBe(false);
  });

  it('hides the checklist when the user has no playlists', async () => {
    getLibrary.mockResolvedValue({ ...library, playlists: [] });
    renderAt('/upload/');
    await act(async () => {});
    expect(screen.queryByText('Add to playlists')).toBeNull();
  });

  it('shows playlist errors under the checklist, not in the summary', async () => {
    uploadWithProgress.mockRejectedValue(
      new ApiError(400, 'Please correct the errors below.', { playlists: ['Select a valid choice.'] }),
    );
    renderAt('/upload/');
    await screen.findByText('Add to playlists');
    submit();
    const msg = await screen.findByText('Select a valid choice.');
    expect(msg.closest('.invalid-feedback')).toBeTruthy();
    expect(document.getElementById('error-container')).toBeNull();
  });
});

describe('UploadPlaylistPage m4b support', () => {
  it('explains that .m4b audiobooks are split into chapters', () => {
    renderAt('/playlists/upload/');
    const input = document.getElementById('id_tracks')!;
    const help = document.getElementById(input.getAttribute('aria-describedby')!)!;
    expect(help.textContent).toContain('.m4b audiobook (split into chapters)');
  });

  it('marks picked .m4b files and keeps a processing state until the server answers', async () => {
    let finish: (v: unknown) => void = () => {};
    uploadWithProgress.mockImplementation((_url, _form, onProgress) => {
      onProgress?.({ loaded: 10, total: 10, fraction: 1 });
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    renderAt('/playlists/upload/');
    fireEvent.change(document.getElementById('id_name')!, { target: { value: 'Book' } });
    const book = new File(['x'], 'Book.m4b', { type: 'audio/mp4' });
    const song = new File(['y'], 'Song.mp3', { type: 'audio/mpeg' });
    fireEvent.change(document.getElementById('id_tracks')!, { target: { files: [book, song] } });
    expect(screen.getByText('(split into chapters)').closest('li')?.textContent).toContain('Book.m4b');
    expect(screen.getAllByText('(split into chapters)')).toHaveLength(1);

    submit();
    expect(await screen.findByText('Processing…')).toBeTruthy();
    expect(sentForm().getAll('tracks').map((f) => (f as File).name)).toEqual(['Book.m4b', 'Song.mp3']);

    await act(async () => finish({ playlist: { id: 5 } }));
    await screen.findByText('playlist detail page');
  });
});


describe('UploadPlaylistPage artist and .m4b autofill', () => {
  const cover = new Blob([new Uint8Array([0xff, 0xd8])], { type: 'image/jpeg' });
  const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
  const pick = (...files: File[]) => fireEvent.change(document.getElementById('id_tracks')!, { target: { files } });

  beforeEach(() => {
    readMp4Tags.mockResolvedValue({ title: 'The Way of Kings', artist: 'Brandon Sanderson', cover });
    uploadWithProgress.mockResolvedValue({ playlist: { id: 5 } });
  });

  it('sends the artist typed for a plain upload', async () => {
    renderAt('/playlists/upload/');
    fireEvent.change(document.getElementById('id_name')!, { target: { value: 'Mix' } });
    fireEvent.change(document.getElementById('id_artist')!, { target: { value: 'Someone' } });
    pick(new File(['y'], 'Song.mp3', { type: 'audio/mpeg' }));
    submit();
    await screen.findByText('playlist detail page');
    expect(sentForm().get('artist')).toBe('Someone');
    expect(sentForm().get('default_track_type')).toBe('song');
  });

  it('fills name, artist, images and audiobook type from a picked .m4b', async () => {
    renderAt('/playlists/upload/');
    pick(new File(['x'], 'Book 1.m4b', { type: 'audio/mp4' }));
    await waitFor(() => expect(value('id_name')).toBe('The Way of Kings'));
    expect(value('id_artist')).toBe('Brandon Sanderson');
    expect(value('id_default_track_type')).toBe('audiobook');
    expect(document.getElementById('autofill-note')?.textContent).toContain('Details and cover filled in from Book 1.m4b');

    submit();
    await screen.findByText('playlist detail page');
    const form = sentForm();
    expect(form.get('name')).toBe('The Way of Kings');
    expect(form.get('artist')).toBe('Brandon Sanderson');
    expect((form.get('image') as File).name).toBe('Book 1 cover.jpg');
    expect((form.get('default_track_icon') as File).name).toBe('Book 1 cover.jpg');
  });

  it('keeps what the user typed, and clears its own values when the .m4b is removed', async () => {
    renderAt('/playlists/upload/');
    fireEvent.change(document.getElementById('id_name')!, { target: { value: 'My Name' } });
    pick(new File(['x'], 'Book.m4b', { type: 'audio/mp4' }));
    await waitFor(() => expect(value('id_artist')).toBe('Brandon Sanderson'));
    expect(value('id_name')).toBe('My Name');

    pick(new File(['y'], 'Song.mp3', { type: 'audio/mpeg' }));
    await waitFor(() => expect(value('id_artist')).toBe(''));
    expect(value('id_name')).toBe('My Name');
    expect(value('id_default_track_type')).toBe('song');
    expect(document.getElementById('autofill-note')).toBeNull();
    submit();
    await screen.findByText('playlist detail page');
    expect(sentForm().get('image')).toBeNull();
  });

  it('names the playlist after the last folder picked, unless a name was typed', async () => {
    renderAt('/playlists/upload/');
    const pickFolder = (folder: string) => {
      const file = new File(['y'], '1.mp3', { type: 'audio/mpeg' });
      Object.defineProperty(file, 'webkitRelativePath', { value: `${folder}/1.mp3` });
      fireEvent.change(document.querySelector('input[webkitdirectory]')!, { target: { files: [file] } });
    };
    pickFolder('Wrong album');
    expect(value('id_name')).toBe('Wrong album');
    pickFolder('Right album');
    expect(value('id_name')).toBe('Right album');

    pick(new File(['x'], 'Book.m4b', { type: 'audio/mp4' }));
    await waitFor(() => expect(value('id_name')).toBe('The Way of Kings'));
    pickFolder('Right album');
    expect(value('id_name')).toBe('Right album');

    fireEvent.change(document.getElementById('id_name')!, { target: { value: 'Mine' } });
    pickFolder('Wrong album');
    expect(value('id_name')).toBe('Mine');
  });

  it('falls back to the file name when the .m4b has no tags', async () => {
    readMp4Tags.mockResolvedValue({});
    renderAt('/playlists/upload/');
    pick(new File(['x'], 'Untagged Book.m4b', { type: 'audio/mp4' }));
    await waitFor(() => expect(value('id_name')).toBe('Untagged Book'));
    expect(value('id_artist')).toBe('');
  });
});

describe('UploadPlaylistPage with an EPUB', () => {
  const mp3 = new File(['a'], '1.mp3', { type: 'audio/mpeg' });
  const epub = new File(['b'], 'Book.epub');
  const type = () => (screen.getByLabelText('Type') as HTMLSelectElement).value;
  const inFolder = (file: File) => Object.defineProperty(new File([file], file.name), 'webkitRelativePath', { value: `Rain/${file.name}` });

  it('sends the EPUB chosen, for an audiobook', async () => {
    uploadWithProgress.mockResolvedValue({ playlist: { id: 5 } });
    renderAt('/playlists/upload/');
    fireEvent.change(screen.getByLabelText('EPUB (optional)'), { target: { files: [epub] } });
    expect(type()).toBe('audiobook');
    fireEvent.change(screen.getByLabelText('Audio files'), { target: { files: [mp3] } });
    submit();
    await screen.findByText('playlist detail page');
    expect((sentForm().get('ebook') as File).name).toBe('Book.epub');
    expect(sentForm().getAll('tracks')).toHaveLength(1);
  });

  it('takes the EPUB in a folder for the book, and not for a file it skipped', async () => {
    uploadWithProgress.mockResolvedValue({ playlist: { id: 5 } });
    renderAt('/playlists/upload/');
    const folder = document.querySelector('input[webkitdirectory]')!;
    fireEvent.change(folder, { target: { files: [mp3, epub, new File([''], 'notes.txt')].map(inFolder) } });
    expect(screen.getByText(/skipped 1 non-audio file:/)).toBeTruthy();
    submit();
    await screen.findByText('playlist detail page');
    expect((sentForm().get('ebook') as File).name).toBe('Book.epub');
    expect(sentForm().getAll('tracks')).toHaveLength(1);
  });

  it('drops an EPUB it found when other files are picked, but not one the user chose', () => {
    renderAt('/playlists/upload/');
    const files = screen.getByLabelText('Audio files');
    fireEvent.change(files, { target: { files: [mp3, epub] } });
    fireEvent.change(files, { target: { files: [mp3] } });
    submit();
    expect(sentForm().get('ebook')).toBeNull();
    cleanup();
    vi.clearAllMocks();
    renderAt('/playlists/upload/');
    fireEvent.change(screen.getByLabelText('EPUB (optional)'), { target: { files: [new File(['c'], 'Mine.epub')] } });
    fireEvent.change(screen.getByLabelText('Audio files'), { target: { files: [mp3, epub] } });
    submit();
    expect((sentForm().get('ebook') as File).name).toBe('Mine.epub');
  });

  it('goes back to music when the EPUB goes, unless the user picked the type', () => {
    renderAt('/playlists/upload/');
    const folder = document.querySelector('input[webkitdirectory]')!;
    fireEvent.change(folder, { target: { files: [mp3, epub].map(inFolder) } });
    expect(type()).toBe('audiobook');
    fireEvent.change(folder, { target: { files: [mp3].map(inFolder) } });
    expect(type()).toBe('song');

    fireEvent.change(folder, { target: { files: [mp3, epub].map(inFolder) } });
    fireEvent.click(screen.getByRole('button', { name: "Don't use it" }));
    expect(type()).toBe('song');
    submit();
    expect(sentForm().get('ebook')).toBeNull();
    expect(sentForm().getAll('tracks')).toHaveLength(1);
    cleanup();

    renderAt('/playlists/upload/');
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'podcast' } });
    fireEvent.change(screen.getByLabelText('EPUB (optional)'), { target: { files: [epub] } });
    expect(type()).toBe('podcast');
  });

  it('stays an audiobook when an .m4b makes way for an EPUB', async () => {
    renderAt('/playlists/upload/');
    const folder = document.querySelector('input[webkitdirectory]')!;
    fireEvent.change(folder, { target: { files: [inFolder(new File(['x'], 'Book.m4b'))] } });
    await waitFor(() => expect(type()).toBe('audiobook'));
    fireEvent.change(folder, { target: { files: [mp3, epub].map(inFolder) } });
    expect(type()).toBe('audiobook');
  });

  it('shows what is wrong with the EPUB at its field', async () => {
    uploadWithProgress.mockRejectedValue(new ApiError(400, 'Bad', { ebook: ['This EPUB is damaged.'] }));
    renderAt('/playlists/upload/');
    fireEvent.change(screen.getByLabelText('Audio files'), { target: { files: [mp3] } });
    submit();
    expect((await screen.findByText('This EPUB is damaged.')).closest('#id_ebook-errors')).toBeTruthy();
  });
});
