// Upload a set of audio files (picked individually or as a folder) as a new
// playlist. Each file becomes a track with the default type and icon, except
// an .m4b audiobook, which the server splits into one track per chapter.
// Picking an .m4b fills in the name, artist, images and type from its tags. An
// EPUB among the files is taken for the book to read along in.

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../api/client';
import type { PlaylistSummary, TrackType } from '../api/types';
import FieldErrors, { errorProps, fieldLabel } from '../components/FieldErrors';
import EbookField from '../components/playlists/EbookField';
import { useToast } from '../components/Toasts';
import { formatBytes } from '../lib/format';
import { TRACK_TYPES } from '../lib/media';
import { readMp4Tags } from '../lib/mp4Tags';
import { useNavigateWhenShown } from '../lib/pageCover';
import { CANCELS_UPLOAD, useLeaveWarning } from '../lib/useLeaveWarning';
import { useShowErrors } from '../lib/useShowErrors';
import { uploadWithProgress } from '../lib/upload';

const AUDIO_EXT = /\.(mp3|m4a|m4b|aac|wav|flac|ogg|oga|opus|wma|aif|aiff|webm|mp4)$/i;

/** Most files the server takes at once (DATA_UPLOAD_MAX_NUMBER_FILES in settings.py, less the images). */
const MAX_FILES = 500;

function isAudio(file: File): boolean {
  return file.type.startsWith('audio/') || AUDIO_EXT.test(file.name);
}

/** .m4b audiobooks are split server-side into one track per chapter. */
function isAudiobook(file: File): boolean {
  return /\.m4b$/i.test(file.name);
}

function isEpub(file: File): boolean {
  return /\.epub$/i.test(file.name);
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
  const navigate = useNavigateWhenShown();
  const toast = useToast();

  const [name, setName] = useState('');
  const [artist, setArtist] = useState('');
  const [image, setImage] = useState<File | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [skipped, setSkipped] = useState(0);
  const [ebook, setEbook] = useState<File | null>(null);
  const [defaultIcon, setDefaultIcon] = useState<File | null>(null);
  const [pickedType, setPickedType] = useState<TrackType | null>(null);

  const [uploading, setUploading] = useState(false);
  const [percent, setPercent] = useState(0);
  const [complete, setComplete] = useState(false);
  const [errors, setErrors] = useState<Errors | null>(null);

  const filesInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const iconInputRef = useRef<HTMLInputElement>(null);
  const ebookInputRef = useRef<HTMLInputElement>(null);
  /** The EPUB that was among the files picked, which goes when others are. */
  const foundEbook = useRef<File | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // What the last .m4b filled in. A field still holding that value (or still
  // empty) follows the next pick; anything the user typed or chose stays.
  const [autofill, setAutofill] = useState<Autofill | null>(null);
  const autofillRef = useRef<Autofill | null>(null);
  const valuesRef = useRef({ name, artist, image, defaultIcon });
  valuesRef.current = { name, artist, image, defaultIcon };
  // Until the user picks one. Only audiobooks have a book to read along in.
  const defaultType = pickedType ?? (autofill || ebook ? 'audiobook' : 'song');
  const pickCount = useRef(0);
  /** The name taken from the last folder picked. */
  const folderName = useRef('');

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

  useEffect(() => () => abortRef.current?.abort(), []);
  useLeaveWarning(uploading ? CANCELS_UPLOAD : files.length || ebook ? 'Leave without uploading these files?' : null);
  const formRef = useRef<HTMLFormElement>(null);
  useShowErrors(formRef, errors);

  /** Take the EPUB among the files picked, unless the user chose one. */
  const findEbook = (picked: File[]) => {
    if (ebook && ebook !== foundEbook.current) return;
    const found = picked.find(isEpub) ?? null;
    if (found === foundEbook.current) return;
    foundEbook.current = found;
    showInInput(ebookInputRef.current, found);
    setEbook(found);
  };

  const pickFiles = (list: FileList | null) => {
    const all = Array.from(list ?? []);
    findEbook(all);
    const picked = sortFiles(all.filter((f) => !isEpub(f)));
    setFiles(picked);
    setSkipped(0);
    if (folderInputRef.current) folderInputRef.current.value = '';
    if (name === folderName.current) setName('');
    folderName.current = '';
    autofillFrom(picked);
  };

  const pickFolder = (list: FileList | null) => {
    const all = Array.from(list ?? []);
    const audio = sortFiles(all.filter(isAudio));
    setFiles(audio);
    findEbook(all);
    setSkipped(all.filter((f) => !isAudio(f) && !isEpub(f)).length);
    if (filesInputRef.current) filesInputRef.current.value = '';
    // Default the playlist name to the folder's name.
    const folder = all[0]?.webkitRelativePath.split('/')[0];
    const filledIn = autofillRef.current?.name;
    autofillFrom(audio);
    // Unless the user typed a name.
    if (folder && (!name.trim() || name === folderName.current || name === filledIn)) {
      setName(folder);
      folderName.current = folder;
    }
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (files.length === 0) {
      setErrors({ __all__: ['Please select at least one track file.'] });
      return;
    }
    if (files.length > MAX_FILES) {
      setErrors({ __all__: [`Up to ${MAX_FILES} files can be uploaded at once, and you picked ${files.length}.`] });
      return;
    }
    const form = new FormData();
    form.set('name', name);
    form.set('artist', artist);
    if (image) form.set('image', image);
    if (ebook) form.set('ebook', ebook);
    form.set('default_track_type', defaultType);
    if (defaultIcon) form.set('default_track_icon', defaultIcon);
    files.forEach((f) => form.append('tracks', f, f.name));

    const controller = new AbortController();
    abortRef.current = controller;
    setUploading(true);
    setPercent(0);
    setErrors(null);
    try {
      const res = await uploadWithProgress<{ playlist: PlaylistSummary }>(
        '/api/playlists/upload/',
        form,
        (p) => {
          if (p.fraction != null) setPercent(Math.round(p.fraction * 100));
        },
        controller.signal,
      );
      setComplete(true);
      toast('Playlist uploaded.', 'success');
      navigate(res?.playlist ? `/playlists/${res.playlist.id}/` : '/playlists/', { replace: true });
    } catch (err) {
      if (controller.signal.aborted) return; // page left mid-upload
      if (err instanceof ApiError && err.status === 0) {
        setErrors({
          __all__: ['Upload failed. Check your connection and try again.'],
        });
      } else if (err instanceof ApiError && err.status === 504) {
        // nginx stopped waiting; the server carries on.
        setErrors({
          __all__: ['The server is still working on this. Check your playlists in a few minutes before uploading it again.'],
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
  // These errors show under their fields.
  const otherErrors = Object.entries(errors ?? {}).filter(([field]) => !['name', 'artist', 'ebook'].includes(field));

  return (
    <div className="page-narrow">
      <div className="page-head">
        <h1>Upload a playlist</h1>
        <Link to="/upload/">Upload a track</Link>
      </div>
      <form id="upload-form" ref={formRef} onSubmit={onSubmit}>
        <fieldset className="panel" disabled={uploading}>
          <div className="mb-3">
            <label htmlFor="id_name" className="form-label">
              Name
            </label>
            <input
              type="text"
              id="id_name"
              className={`form-control${errors?.name ? ' is-invalid' : ''}`}
              {...errorProps('id_name', errors?.name)}
              maxLength={255}
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <FieldErrors id="id_name" messages={errors?.name} />
          </div>
          <div className="mb-3">
            <label htmlFor="id_artist" className="form-label">
              Artist or author (optional)
            </label>
            <input
              type="text"
              id="id_artist"
              className={`form-control${errors?.artist ? ' is-invalid' : ''}`}
              maxLength={255}
              aria-invalid={errors?.artist ? true : undefined}
              aria-describedby={errors?.artist ? 'id_artist-errors artist-help' : 'artist-help'}
              value={artist}
              onChange={(e) => setArtist(e.target.value)}
            />
            <small id="artist-help" className="form-text text-muted">
              Applies to every track. Leave blank to use each file's tags.
            </small>
            <FieldErrors id="id_artist" messages={errors?.artist} />
          </div>
          <div className="mb-3">
            <label htmlFor="id_image" className="form-label">
              Cover image (optional)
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
              Audio files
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
              Audio files, or an .m4b audiobook (split into chapters).
            </small>
            {autofill && (
              <div className="small text-success mt-1" id="autofill-note">
                <i className="fas fa-wand-magic-sparkles me-1"></i>
                Details{autofill.cover ? ' and cover' : ''} filled in from {autofill.source}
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
          <EbookField inputRef={ebookInputRef} file={ebook} onPick={setEbook} errors={errors?.ebook} />
          <div className="mb-3">
            <label htmlFor="id_default_track_icon" className="form-label">
              Cover for each track (optional)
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
              Type
            </label>
            <select
              id="id_default_track_type"
              className="form-select"
              value={defaultType}
              onChange={(e) => setPickedType(e.target.value as TrackType)}
            >
              {TRACK_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.value === 'song' ? 'Music' : t.label}
                </option>
              ))}
            </select>
          </div>
        </fieldset>

        {otherErrors.length > 0 && (
          <div className="alert alert-danger" role="alert">
            {otherErrors.flatMap(([field, msgs]) =>
              msgs.map((m) => (
                <p key={`${field}:${m}`} className="mb-0">
                  {field === '__all__' ? '' : `${fieldLabel(field)}: `}
                  {m}
                </p>
              )),
            )}
          </div>
        )}

        {uploading && (
          <div className="progress mb-3">
            <div
              className={`progress-bar${complete ? ' bg-success' : ''}${processing ? ' progress-bar-striped progress-bar-animated' : ''}`}
              role="progressbar"
              style={{ width: `${complete ? 100 : percent}%` }}
              aria-valuenow={complete ? 100 : percent}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              {complete ? 'Done' : processing ? 'Processing…' : `${percent}%`}
            </div>
          </div>
        )}

        <div className="d-flex flex-wrap gap-2">
          <button type="submit" id="upload-button" className="btn btn-primary btn-lg fs-6" disabled={uploading}>
            {uploading ? 'Uploading…' : 'Upload playlist'}
          </button>
          <Link to="/playlists/" className="btn btn-secondary btn-lg fs-6" data-leave={uploading ? undefined : ''}>
            Cancel
          </Link>
        </div>
      </form>
    </div>
  );
}
