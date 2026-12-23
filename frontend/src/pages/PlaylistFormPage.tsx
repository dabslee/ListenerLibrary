// Create (/playlists/create/) and edit (/playlists/:id/edit/) a playlist:
// name, image, which of the user's tracks it contains, and its EPUB.

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError } from '../api/client';
import { createPlaylist, getPlaylist, getTrackOptions, updatePlaylist } from '../api/endpoints';
import type { PlaylistDetail, TrackOption } from '../api/types';
import FieldErrors, { errorProps } from '../components/FieldErrors';
import { RowsSkeleton } from '../components/PageParts';
import PickList from '../components/PickList';
import EbookField from '../components/playlists/EbookField';
import { useToast } from '../components/Toasts';
import { useNavigateWhenShown } from '../lib/pageCover';
import { useGoBack } from '../lib/useGoBack';
import { useLeaveWarning } from '../lib/useLeaveWarning';
import { useShowErrors } from '../lib/useShowErrors';

type Errors = Record<string, string[]>;

export default function PlaylistFormPage({ mode }: { mode: 'create' | 'edit' }) {
  const params = useParams();
  const id = mode === 'edit' ? Number(params.id) : null;
  const navigate = useNavigateWhenShown();
  const toast = useToast();
  const goBack = useGoBack(id !== null ? `/playlists/${id}/` : '/playlists/');

  const [options, setOptions] = useState<TrackOption[] | null>(null);
  const [existing, setExisting] = useState<PlaylistDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [image, setImage] = useState<File | null>(null);
  const [ebook, setEbook] = useState<File | null>(null);
  const ebookInputRef = useRef<HTMLInputElement>(null);
  const [removeEbook, setRemoveEbook] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  const [errors, setErrors] = useState<Errors>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setOptions(null);
    setExisting(null);
    setLoadError(null);
    setErrors({});
    setImage(null);
    setEbook(null);
    setRemoveEbook(false);
    Promise.all([getTrackOptions(), id !== null ? getPlaylist(id) : Promise.resolve(null)])
      .then(([opts, playlist]) => {
        if (cancelled) return;
        setOptions(opts);
        setExisting(playlist);
        setName(playlist ? playlist.name : '');
        // Keep only ids the picker can show (the owner's tracks), in playlist order.
        const ownedIds = new Set(opts.map((o) => o.id));
        setSelected(playlist ? playlist.track_ids.filter((t) => ownedIds.has(t)) : []);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 404) setLoadError('Playlist not found.');
        else setLoadError(err instanceof ApiError ? err.message : "Couldn't load the form.");
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    // The tracks field was required in the old form. Also, an edit without
    // any `tracks` would leave the set unchanged rather than empty it.
    if (selected.length === 0) {
      setErrors({ tracks: ['Select at least one track.'] });
      return;
    }
    const form = new FormData();
    form.set('name', name);
    if (image) form.set('image', image);
    if (removeEbook) form.set('remove_ebook', '1');
    else if (ebook) form.set('ebook', ebook);
    selected.forEach((t) => form.append('tracks', String(t)));

    setSubmitting(true);
    setErrors({});
    try {
      if (id !== null) {
        await updatePlaylist(id, form);
        toast('Playlist updated.', 'success');
        goBack();
      } else {
        const { playlist } = await createPlaylist(form);
        toast('Playlist created.', 'success');
        navigate(`/playlists/${playlist.id}/`, { replace: true });
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(Object.keys(err.errors).length ? err.errors : { __all__: [err.message] });
      } else {
        setErrors({ __all__: ['An unexpected error occurred. Please try again.'] });
      }
      setSubmitting(false);
    }
  };

  const formRef = useRef<HTMLFormElement>(null);
  useShowErrors(formRef, errors);
  const changed =
    !!image || !!ebook || removeEbook || name !== (existing?.name ?? '') || selected.join() !== (existing?.track_ids ?? []).join();
  useLeaveWarning(options !== null && changed ? 'Leave without saving this playlist?' : null);

  const title = id !== null ? 'Edit playlist' : 'New playlist';

  let body;
  if (loadError) {
    body = (
      <div className="alert alert-danger mb-0">
        {loadError} <Link to="/playlists/" className="alert-link">Back to playlists</Link>
      </div>
    );
  } else if (options === null) {
    body = (
      <RowsSkeleton rows={5} />
    );
  } else if (existing && !existing.is_owner) {
    body = (
      <div className="alert alert-warning mb-0">
        Only the owner can edit this playlist.{' '}
        <Link to={`/playlists/${existing.id}/`} className="alert-link">Back to the playlist</Link>
      </div>
    );
  } else {
    // Errors for fields this form doesn't show still need to surface.
    const otherErrors = Object.entries(errors)
      .filter(([field]) => !['name', 'image', 'ebook', 'tracks'].includes(field))
      .flatMap(([, msgs]) => msgs);
    body = (
      <form ref={formRef} onSubmit={onSubmit}>
        {otherErrors.length > 0 && (
          <div className="alert alert-danger" role="alert">
            {otherErrors.map((m) => (
              <p key={m} className="mb-0">{m}</p>
            ))}
          </div>
        )}
        <div className="mb-3">
          <label htmlFor="id_name" className="form-label">
            Name
          </label>
          <input
            type="text"
            id="id_name"
            className={`form-control${errors.name ? ' is-invalid' : ''}`}
            {...errorProps('id_name', errors.name)}
            maxLength={255}
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <FieldErrors id="id_name" messages={errors.name} />
        </div>
        <div className="mb-3">
          <label htmlFor="id_image" className="form-label">
            Cover image (optional)
          </label>
          {existing?.image_url && (
            <div className="mb-2">
              <img src={existing.image_url} alt={existing.name} className="img-thumbnail" style={{ maxWidth: 160 }} />
            </div>
          )}
          <input
            type="file"
            id="id_image"
            accept="image/*"
            className={`form-control${errors.image ? ' is-invalid' : ''}`}
            {...errorProps('id_image', errors.image)}
            onChange={(e) => setImage(e.target.files?.[0] ?? null)}
          />
          <FieldErrors id="id_image" messages={errors.image} />
        </div>
        <EbookField
          inputRef={ebookInputRef}
          file={ebook}
          hasBook={!!existing?.ebook_id}
          remove={removeEbook}
          onRemove={setRemoveEbook}
          onPick={setEbook}
          errors={errors.ebook}
        />
        <div className="mb-3">
          <div className="form-label">Tracks</div>
          {options.length === 0 ? (
            <div className={`alert alert-info mb-0${errors.tracks ? ' border-danger' : ''}`}>
              No tracks yet. <Link to="/upload/" className="alert-link">Upload a track</Link>
            </div>
          ) : (
            <PickList
              id="id_tracks"
              what="tracks"
              options={options}
              selected={selected}
              onChange={(next) => {
                setSelected(next);
                if (errors.tracks) setErrors(({ tracks: _dropped, ...rest }) => rest);
              }}
              bulk
              errors={errors.tracks}
            />
          )}
          <FieldErrors id="id_tracks" messages={errors.tracks} />
        </div>
        <div className="d-flex flex-wrap gap-2">
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting && <i className="fas fa-spinner fa-spin me-2"></i>}
            {id !== null ? 'Save changes' : 'Create playlist'}
          </button>
          <button type="button" className="btn btn-secondary" onClick={goBack}>
            Cancel
          </button>
        </div>
      </form>
    );
  }

  return (
    <div className="page-narrow">
      <div className="page-head">
        <h1>{title}</h1>
      </div>
      <div className="panel">{body}</div>
    </div>
  );
}
