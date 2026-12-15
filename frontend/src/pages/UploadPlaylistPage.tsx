// Upload a set of audio files (picked individually or as a folder) as a new
// playlist. Each file becomes a track with the default type and icon, except
// an .m4b audiobook, which the server splits into one track per chapter.

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { ApiError } from '../api/client';
import type { PlaylistSummary, TrackType } from '../api/types';
import FieldErrors, { fieldLabel } from '../components/FieldErrors';
import { useToast } from '../components/Toasts';
import { formatBytes } from '../lib/format';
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

export default function UploadPlaylistPage() {
  const navigate = useNavigate();
  const toast = useToast();

  const [name, setName] = useState('');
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
  const abortRef = useRef<AbortController | null>(null);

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
    setFiles(sortFiles(Array.from(list ?? [])));
    setSkipped(0);
    if (folderInputRef.current) folderInputRef.current.value = '';
  };

  const pickFolder = (list: FileList | null) => {
    const all = Array.from(list ?? []);
    const audio = all.filter(isAudio);
    setFiles(sortFiles(audio));
    setSkipped(all.length - audio.length);
    if (filesInputRef.current) filesInputRef.current.value = '';
    // Default the playlist name to the folder's name.
    const folder = all[0]?.webkitRelativePath.split('/')[0];
    if (folder && !name.trim()) setName(folder);
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (files.length === 0) {
      setErrors({ __all__: ['Please select at least one track file.'] });
      return;
    }
    const form = new FormData();
    form.set('name', name);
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
                <label htmlFor="id_image" className="form-label">
                  Playlist Image
                </label>
                <input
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
                  // Name errors already show under the field.
                  field === 'name'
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
