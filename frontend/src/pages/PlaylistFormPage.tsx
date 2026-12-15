// Create (/playlists/create/) and edit (/playlists/:id/edit/) a playlist:
// name, image and which of the user's tracks it contains.

import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiError } from '../api/client';
import { createPlaylist, getPlaylist, getTrackOptions, updatePlaylist } from '../api/endpoints';
import type { PlaylistDetail, TrackOption } from '../api/types';
import FieldErrors from '../components/FieldErrors';
import TrackPicker from '../components/playlists/TrackPicker';
import { useToast } from '../components/Toasts';

type Errors = Record<string, string[]>;

export default function PlaylistFormPage({ mode }: { mode: 'create' | 'edit' }) {
  const params = useParams();
  const id = mode === 'edit' ? Number(params.id) : null;
  const navigate = useNavigate();
  const toast = useToast();

  const [options, setOptions] = useState<TrackOption[] | null>(null);
  const [existing, setExisting] = useState<PlaylistDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [image, setImage] = useState<File | null>(null);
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
        else setLoadError(err instanceof ApiError ? err.message : 'Could not load the form.');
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
    selected.forEach((t) => form.append('tracks', String(t)));

    setSubmitting(true);
    setErrors({});
    try {
      if (id !== null) {
        await updatePlaylist(id, form);
        toast('Playlist updated.', 'success');
      } else {
        await createPlaylist(form);
        toast('Playlist created.', 'success');
      }
      navigate('/playlists/');
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(Object.keys(err.errors).length ? err.errors : { __all__: [err.message] });
      } else {
        setErrors({ __all__: ['An unexpected error occurred. Please try again.'] });
      }
      setSubmitting(false);
    }
  };

  const title = id !== null ? `Edit Playlist: ${existing?.name ?? ''}` : 'Create New Playlist';

  let body;
  if (loadError) {
    body = (
      <div className="alert alert-danger mb-0">
        {loadError} <Link to="/playlists/" className="alert-link">Back to playlists</Link>
      </div>
    );
  } else if (options === null) {
    body = (
      <div className="text-center text-muted my-4">
        <i className="fas fa-spinner fa-spin me-2"></i>Loading...
      </div>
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
      .filter(([field]) => !['name', 'image', 'tracks'].includes(field))
      .flatMap(([, msgs]) => msgs);
    body = (
      <form onSubmit={onSubmit}>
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
            maxLength={255}
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <FieldErrors messages={errors.name} />
        </div>
        <div className="mb-3">
          <label htmlFor="id_image" className="form-label">
            Image
          </label>
          {existing?.image_url && (
            <div className="mb-2">
              <img src={existing.image_url} alt={existing.name} className="img-thumbnail" style={{ maxWidth: 200 }} />
            </div>
          )}
          <input
            type="file"
            id="id_image"
            accept="image/*"
            className={`form-control${errors.image ? ' is-invalid' : ''}`}
            onChange={(e) => setImage(e.target.files?.[0] ?? null)}
          />
          <FieldErrors messages={errors.image} />
        </div>
        <div className="mb-3">
          <label htmlFor="id_tracks" className="form-label">
            Tracks
          </label>
          <TrackPicker
            options={options}
            selected={selected}
            onChange={(next) => {
              setSelected(next);
              if (errors.tracks) setErrors(({ tracks: _dropped, ...rest }) => rest);
            }}
            invalid={!!errors.tracks}
          />
          <FieldErrors messages={errors.tracks} />
        </div>
        <button type="submit" className="btn btn-primary me-1" disabled={submitting}>
          {submitting && <i className="fas fa-spinner fa-spin me-2"></i>}
          {id !== null ? 'Save Changes' : 'Create Playlist'}
        </button>
        <Link to="/playlists/" className="btn btn-secondary">
          Cancel
        </Link>
      </form>
    );
  }

  return (
    <div className="container mt-4">
      <div className="card">
        <div className="card-header">
          <h2>{title}</h2>
        </div>
        <div className="card-body">{body}</div>
      </div>
    </div>
  );
}
