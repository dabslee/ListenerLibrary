// Upload a set of audio files (picked individually or as a folder) as a new
// playlist. Each file becomes a track with the default type and icon, except
// an .m4b audiobook, which the server splits into one track per chapter.
// Picking an .m4b fills in the name, artist, images and type from its tags.

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { ApiError } from '../api/client';
import type { PlaylistSummary, TrackType } from '../api/types';
import FieldErrors, { fieldLabel } from '../components/FieldErrors';
import { useToast } from '../components/Toasts';
import { formatBytes } from '../lib/format';
import { readMp4Tags } from '../lib/mp4Tags';
import { uploadWithProgress } from '../lib/upload';

const AUDIO_EXT = /\.(mp3|m4a|m4b|aac|wav|flac|ogg|oga|opus|wma|aif|aiff|webm|mp4)$/i;

function isAudio(file: File): boolean {
  return file.type.startsWith('audio/') || AUDIO_EXT.test(file.name);
}

/** .m4b audiobooks are split server-side into one track per chapter. */
function isAudiobook(file: File): boolean {
  return /\.m4b$/i.test(file.name);
}

function pathOf(file: File): string {
  return file.webkitRelativePath || file.name;
}

/** Track order = upload order, so sort naturally ("2 - x" before "10 - y"). */
function sortFiles(files: File[]): File[] {
  return [...files].sort((a, b) => pathOf(a).localeCompare(pathOf(b), undefined, { numeric: true, sensitivity: 'base' }));
}

type Errors = Record<string, string[]>;

/** Form values filled in from an .m4b's tags. */
interface Autofill {
  source: string;
  name?: string;
  artist?: string;
  cover?: File;
}

/** Shows `file` in a file input (not possible where DataTransfer is missing). */
function showInInput(input: HTMLInputElement | null, file: File | null) {
  if (!input) return;
  if (!file) {
    input.value = '';
    return;
  }
  if (typeof DataTransfer === 'undefined') return;
  const transfer = new DataTransfer();
  transfer.items.add(file);
  input.files = transfer.files;
}

async function readAutofill(book: File): Promise<Autofill> {
  const stem = book.name.replace(/\.[^/.]+$/, '');
  let tags: Awaited<ReturnType<typeof readMp4Tags>> = {};
  try {
    tags = await readMp4Tags(book);
  } catch {
    // Unreadable tags just mean nothing to fill in beyond the file name.
  }
  const extension = tags.cover?.type === 'image/png' ? 'png' : 'jpg';
  return {
    source: book.name,
    name: tags.title || tags.album || stem,
    artist: tags.artist || tags.albumArtist,
    cover: tags.cover && new File([tags.cover], `${stem} cover.${extension}`, { type: tags.cover.type }),
  };
}

export default function UploadPlaylistPage() {
  const navigate = useNavigate();
  const toast = useToast();

  const [name, setName] = useState('');
  const [artist, setArtist] = useState('');
  const [image, setImage] = useState<File | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [skipped, setSkipped] = useState(0);
  const [defaultIcon, setDefaultIcon] = useState<File | null>(null);
  const [defaultType, setDefaultType] = useState<TrackType>('song');

  const [uploading, setUploading] = useState(false);
  const [percent, setPercent] = useState(0);
  const [complete, setComplete] = useState(false);
  const [errors, setErrors] = useState<Errors | null>(null);

  const filesInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const iconInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  // What the last .m4b filled in. A field still holding that value (or still
  // empty) follows the next pick; anything the user typed or chose stays.
  const [autofill, setAutofill] = useState<Autofill | null>(null);
  const autofillRef = useRef<Autofill | null>(null);
  const valuesRef = useRef({ name, artist, image, defaultIcon, defaultType });
  valuesRef.current = { name, artist, image, defaultIcon, defaultType };
  const pickCount = useRef(0);

  const applyAutofill = (next: Autofill | null) => {
    const prev = autofillRef.current;
    const v = valuesRef.current;
    const follows = <T,>(current: T, previous: T | undefined, empty: T) => current === empty || current === previous;
    if (follows(v.name, prev?.name, '')) setName(next?.name ?? '');
    if (follows(v.artist, prev?.artist, '')) setArtist(next?.artist ?? '');
    const cover = next?.cover ?? null;
    if (follows(v.image, prev?.cover, null)) {
      setImage(cover);
      showInInput(imageInputRef.current, cover);
    }
    if (follows(v.defaultIcon, prev?.cover, null)) {
      setDefaultIcon(cover);
      showInInput(iconInputRef.current, cover);
    }
    // Audiobooks are podcasts (so each chapter remembers its position).
    if (next && !prev && v.defaultType === 'song') setDefaultType('podcast');
    if (!next && prev && v.defaultType === 'podcast') setDefaultType('song');
    autofillRef.current = next;
    setAutofill(next);
  };

  const autofillFrom = (picked: File[]) => {
    const pick = ++pickCount.current;
    const book = picked.find(isAudiobook);
    if (!book) {
      applyAutofill(null);
      return;
    }
    void readAutofill(book).then((next) => {
      // A later pick wins over a slow read of an earlier one.
      if (pick === pickCount.current) applyAutofill(next);
    });
  };

  // Leaving the page cancels the upload (as it did with the old full-page
  // form); warn before a reload/close while it runs.
  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => {
    if (!uploading) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [uploading]);

  const pickFiles = (list: FileList | null) => {
    const picked = sortFiles(Array.from(list ?? []));
    setFiles(picked);
    setSkipped(0);
    if (folderInputRef.current) folderInputRef.current.value = '';
    autofillFrom(picked);
  };

  const pickFolder = (list: FileList | null) => {
    const all = Array.from(list ?? []);
    const audio = sortFiles(all.filter(isAudio));
    setFiles(audio);
    setSkipped(all.length - audio.length);
    if (filesInputRef.current) filesInputRef.current.value = '';
    // Default the playlist name to the folder's name.
    const folder = all[0]?.webkitRelativePath.split('/')[0];
    if (folder && !name.trim()) setName(folder);
    autofillFrom(audio);
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (files.length === 0) {
      setErrors({ __all__: ['Please select at least one track file.'] });
      return;
    }
    const form = new FormData();
    form.set('name', name);
    form.set('artist', artist);
    if (image) form.set('image', image);
    form.set('default_track_type', defaultType);
    if (defaultIcon) form.set('default_track_icon', defaultIcon);
    files.forEach((f) => form.append('tracks', f, f.name));

    const controller = new AbortController();
    abortRef.current = controller;
    setUploading(true);
    setPercent(0);
    setErrors(null);
    try {
      await uploadWithProgress<{ playlist: PlaylistSummary }>(
        '/api/playlists/upload/',
        form,
        (p) => {
          if (p.fraction != null) setPercent(Math.round(p.fraction * 100));
        },
        controller.signal,
      );
      setComplete(true);
      toast('Playlist uploaded successfully!', 'success');
      navigate('/playlists/');
    } catch (err) {
      if (controller.signal.aborted) return; // page left mid-upload
      if (err instanceof ApiError && err.status === 0) {
        setErrors({
          __all__: ['An error occurred during the upload. Please check your network connection and try again.'],
        });
      } else if (err instanceof ApiError) {
        setErrors(Object.keys(err.errors).length ? err.errors : { __all__: [err.message] });
      } else {
        setErrors({ __all__: ['An unexpected error occurred. Please try again.'] });
      }
      setUploading(false);
    } finally {
      abortRef.current = null;
    }
  };

  const totalSize = files.reduce((sum, f) => sum + f.size, 0);
  // Once every byte is sent the server still has to save the files (and split
  // any audiobooks, which can take a while), so say so instead of sitting at 100%.
  const processing = uploading && !complete && percent >= 100;
  const errorEntries = errors ? Object.entries(errors) : [];

  return (
    <div className="container mt-4">
      <div className="card">
        <div className="card-header">
          <h2>Upload New Playlist</h2>
        </div>
        <div className="card-body">
          <form id="upload-form" onSubmit={onSubmit}>
            <fieldset disabled={uploading}>
              <div className="mb-3">
                <label htmlFor="id_name" className="form-label">
                  Playlist Name
                </label>
                <input
                  type="text"
                  id="id_name"
                  className={`form-control${errors?.name ? ' is-invalid' : ''}`}
                  maxLength={255}
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <FieldErrors messages={errors?.name} />
              </div>
              <div className="mb-3">
                <label htmlFor="id_artist" className="form-label">
                  Artist (Optional)
                </label>
                <input
                  type="text"
                  id="id_artist"
                  className={`form-control${errors?.artist ? ' is-invalid' : ''}`}
                  maxLength={255}
                  aria-describedby="artist-help"
                  value={artist}
                  onChange={(e) => setArtist(e.target.value)}
                />
                <small id="artist-help" className="form-text text-muted">
                  Set on every track. Leave blank to keep each file's own artist.
                </small>
                <FieldErrors messages={errors?.artist} />
              </div>
              <div className="mb-3">
                <label htmlFor="id_image" className="form-label">
                  Playlist Image
                </label>
                <input
                  ref={imageInputRef}
                  type="file"
                  id="id_image"
                  accept="image/*"
                  className="form-control"
                  onChange={(e) => setImage(e.target.files?.[0] ?? null)}
                />
              </div>
              <div className="mb-3">
                <label htmlFor="id_tracks" className="form-label">
                  Track Files
                </label>
                <input
                  ref={filesInputRef}
                  type="file"
                  id="id_tracks"
                  multiple
                  className="form-control"
                  aria-describedby="tracks-help"
                  onChange={(e) => pickFiles(e.target.files)}
                />
                <small id="tracks-help" className="form-text text-muted">
                  Pick one or more audio files, or an <strong>.m4b</strong> audiobook to split it into one track per
                  chapter.
                </small>
                {autofill && (
                  <div className="small text-success mt-1" id="autofill-note">
                    <i className="fas fa-wand-magic-sparkles me-1"></i>
                    Filled in the playlist details from {autofill.source}
                    {autofill.cover ? ', including its cover art' : ''}. Change anything you like.
                  </div>
                )}
                <div className="mt-2">
                  <button
                    type="button"
                    className="btn btn-outline-secondary btn-sm"
                    onClick={() => folderInputRef.current?.click()}
                  >
                    <i className="fas fa-folder-open me-1"></i>Choose a folder instead
                  </button>
                  {/* webkitdirectory isn't in React's input props, so set it on the element. */}
                  <input
                    ref={(el) => {
                      folderInputRef.current = el;
                      el?.setAttribute('webkitdirectory', '');
                    }}
                    type="file"
                    multiple
                    className="d-none"
                    onChange={(e) => pickFolder(e.target.files)}
                  />
                </div>
                {files.length > 0 && (
                  <div className="mt-2 small">
                    <div className="text-muted">
                      {files.length} file{files.length === 1 ? '' : 's'} ({formatBytes(totalSize)}), added in this
                      order
                      {skipped > 0 && `; skipped ${skipped} non-audio file${skipped === 1 ? '' : 's'}`}:
                    </div>
                    <ol className="mb-0 ps-4 overflow-auto" style={{ maxHeight: 160 }}>
                      {files.map((f) => (
                        <li key={pathOf(f)} className="text-truncate">
                          {f.name}
                          {isAudiobook(f) && <span className="text-muted"> (split into chapters)</span>}
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
              </div>
              <div className="mb-3">
                <label htmlFor="id_default_track_icon" className="form-label">
                  Default Track Icon (Optional)
                </label>
                <input
                  ref={iconInputRef}
                  type="file"
                  id="id_default_track_icon"
                  accept="image/*"
                  className="form-control"
                  onChange={(e) => setDefaultIcon(e.target.files?.[0] ?? null)}
                />
              </div>
              <div className="mb-3">
                <label htmlFor="id_default_track_type" className="form-label">
                  Default Track Type
                </label>
                <select
                  id="id_default_track_type"
                  className="form-select"
                  value={defaultType}
                  onChange={(e) => setDefaultType(e.target.value as TrackType)}
                >
                  <option value="song">Song</option>
                  <option value="podcast">Podcast</option>
                </select>
              </div>
            </fieldset>

            {errorEntries.length > 0 && (
              <div className="alert alert-danger" role="alert">
                {errorEntries.flatMap(([field, msgs]) =>
                  // Name and artist errors already show under their fields.
                  field === 'name' || field === 'artist'
                    ? []
                    : msgs.map((m) => (
                        <p key={`${field}:${m}`} className="mb-0">
                          {field === '__all__' ? '' : `${fieldLabel(field)}: `}
                          {m}
                        </p>
                      )),
                )}
              </div>
            )}

            {uploading && (
              <div className="progress mt-3">
                <div
                  className={`progress-bar${complete ? ' bg-success' : ''}${processing ? ' progress-bar-striped progress-bar-animated' : ''}`}
                  role="progressbar"
                  style={{ width: `${complete ? 100 : percent}%` }}
                  aria-valuenow={complete ? 100 : percent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  {complete ? 'Upload Complete!' : processing ? 'Processing...' : `${percent}%`}
                </div>
              </div>
            )}

            <button type="submit" id="upload-button" className="btn btn-primary mt-3 me-1" disabled={uploading}>
              {uploading ? 'Uploading...' : 'Upload Playlist'}
            </button>
            <Link to="/playlists/" className="btn btn-secondary mt-3">
              Cancel
            </Link>
          </form>
        </div>
      </div>
    </div>
  );
}
