// Upload a track: track fields, an optional
// "Add to playlists" checklist of the user's own playlists, optional SRT
// transcript or auto-transcription request, and an XHR progress bar.
// Opened from a playlist's menu (/upload/?playlist=<id>),
// that playlist starts checked and a successful upload returns to it.

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ApiError } from '../api/client';
import { getLibrary } from '../api/endpoints';
import type { PlaylistRef, Track } from '../api/types';
import { useToast } from '../components/Toasts';
import FieldErrors from '../components/FieldErrors';
import TrackFields, { summaryErrors, type TrackFieldValues } from '../components/tracks/TrackFields';
import { sortPlaylists } from '../components/tracks/playlistSort';
import { useGoBack } from '../lib/useGoBack';
import { CANCELS_UPLOAD, useLeaveWarning } from '../lib/useLeaveWarning';
import { useShowErrors } from '../lib/useShowErrors';
import { uploadWithProgress } from '../lib/upload';

export default function UploadTrackPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const goBack = useGoBack('/tracks/');
  const [searchParams] = useSearchParams();
  const fromPlaylistParam = searchParams.get('playlist');
  const fromPlaylistId = fromPlaylistParam && /^\d+$/.test(fromPlaylistParam) ? Number(fromPlaylistParam) : null;
  const [values, setValues] = useState<TrackFieldValues>({ name: '', artist: '', type: '' });
  const [file, setFile] = useState<File | null>(null);
  const [icon, setIcon] = useState<File | null>(null);
  const [srt, setSrt] = useState<File | null>(null);
  const [requestTranscript, setRequestTranscript] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [percent, setPercent] = useState(0);
  const [complete, setComplete] = useState(false);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // The user's own playlists, by name (as the old form listed them); null
  // until loaded. If they can't be loaded the checklist is just left out.
  const [playlists, setPlaylists] = useState<PlaylistRef[] | null>(null);
  const [selectedPlaylists, setSelectedPlaylists] = useState<Set<number>>(() => new Set());

  useEffect(() => {
    let cancelled = false;
    getLibrary()
      .then((lib) => !cancelled && setPlaylists(sortPlaylists(lib.playlists, { key: 'name', dir: 'asc' })))
      .catch(() => !cancelled && setPlaylists([]));
    return () => {
      cancelled = true;
    };
  }, []);

  // Preselect the playlist we came from, if it is one of the user's own.
  useEffect(() => {
    if (fromPlaylistId != null && playlists?.some((p) => p.id === fromPlaylistId)) {
      setSelectedPlaylists(new Set([fromPlaylistId]));
    }
  }, [fromPlaylistId, playlists]);

  const togglePlaylist = (id: number, checked: boolean) =>
    setSelectedPlaylists((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });

  useEffect(() => () => abortRef.current?.abort(), []);
  useLeaveWarning(uploading ? CANCELS_UPLOAD : file ? 'Leave without uploading this track?' : null);
  const formRef = useRef<HTMLFormElement>(null);
  useShowErrors(formRef, errors);

  const onFile = (f: File | null) => {
    setFile(f);
    // Default the name to the file name without its extension.
    if (f && !values.name.trim()) setValues((v) => ({ ...v, name: f.name.replace(/\.[^/.]+$/, '') }));
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const form = new FormData();
    form.set('name', values.name);
    form.set('artist', values.artist);
    form.set('type', values.type);
    if (file) form.set('file', file);
    if (icon) form.set('icon', icon);
    if (srt) form.set('source_file', srt);
    if (requestTranscript) form.set('request_transcript', 'on');
    for (const p of playlists ?? []) {
      if (selectedPlaylists.has(p.id)) form.append('playlists', String(p.id));
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setUploading(true);
    setPercent(0);
    setErrors({});
    setErrorMessage(null);
    try {
      const res = await uploadWithProgress<{ track: Track }>(
        '/api/tracks/',
        form,
        (p) => p.fraction != null && setPercent(Math.round(p.fraction * 100)),
        controller.signal,
      );
      setComplete(true);
      toast('Track uploaded.', 'success');
      // Back to the playlist we came from if the track went into it.
      const backToPlaylist = fromPlaylistId != null && res?.track?.playlist_ids?.includes(fromPlaylistId);
      navigate(backToPlaylist ? `/playlists/${fromPlaylistId}/` : '/tracks/?sort=last_modified', { replace: true });
    } catch (err) {
      if (controller.signal.aborted) return; // navigated away
      if (err instanceof ApiError) {
        setErrors(err.errors);
        setErrorMessage(
          err.status === 0
            ? 'An error occurred during the upload. Please check your network connection and try again.'
            : err.message,
        );
      } else {
        setErrorMessage('An unexpected error occurred. Please try again.');
      }
      setUploading(false);
    } finally {
      abortRef.current = null;
    }
  };

  /** Stops the upload; the form stays as it is. */
  const cancelUpload = () => {
    abortRef.current?.abort();
    setUploading(false);
  };

  const showPlaylists = !!playlists?.length;
  // Playlist errors show under the checklist, or in the summary without it.
  const summary = useMemo(() => {
    if (!showPlaylists || !errors.playlists) return summaryErrors(errors, errorMessage);
    const { playlists: _shown, ...rest } = errors;
    return summaryErrors(rest, Object.keys(rest).length ? errorMessage : null);
  }, [errors, errorMessage, showPlaylists]);

  return (
    <div className="page-narrow">
      <div className="page-head">
        <h1>Upload a track</h1>
        <Link to="/playlists/upload/">Upload an album or audiobook instead</Link>
      </div>
      <form id="upload-form" ref={formRef} onSubmit={(e) => void onSubmit(e)}>
        <div className="panel">
          <TrackFields
            values={values}
            onChange={setValues}
            onFile={onFile}
            onIcon={setIcon}
            errors={errors}
            disabled={uploading}
          />
        </div>

        {showPlaylists && (
          <fieldset className="panel" disabled={uploading}>
            <h2>Add to playlists</h2>
            <div style={{ maxHeight: 220, overflowY: 'auto' }}>
              {playlists.map((p, i) => (
                <div key={p.id} className="form-check">
                  <input
                    className="form-check-input"
                    type="checkbox"
                    name="playlists"
                    id={`id_playlists_${i}`}
                    value={p.id}
                    checked={selectedPlaylists.has(p.id)}
                    onChange={(e) => togglePlaylist(p.id, e.target.checked)}
                  />
                  <label className="form-check-label" htmlFor={`id_playlists_${i}`}>
                    {p.name}
                  </label>
                </div>
              ))}
            </div>
            <FieldErrors messages={errors.playlists} />
          </fieldset>
        )}

        <fieldset className="panel" disabled={uploading}>
          <h2>Transcript</h2>
          <p className="text-muted">Optional. A transcript can be read along with the audio and searched.</p>
          <div className="mb-3">
            <label className="form-label" htmlFor="id_source_file">
              A transcript you have (.srt)
            </label>
            <input
              type="file"
              id="id_source_file"
              name="source_file"
              accept=".srt"
              className={`form-control${errors.source_file?.length ? ' is-invalid' : ''}`}
              onChange={(e) => setSrt(e.target.files?.[0] ?? null)}
            />
            <FieldErrors messages={errors.source_file} />
          </div>
          <div className="form-check">
            <input
              className="form-check-input"
              type="checkbox"
              id="request-transcript-checkbox"
              name="request_transcript"
              checked={requestTranscript}
              onChange={(e) => setRequestTranscript(e.target.checked)}
            />
            <label className="form-check-label" htmlFor="request-transcript-checkbox">
              Or have it transcribed automatically
            </label>
          </div>
        </fieldset>

        {summary.length > 0 && (
          <div id="error-container" className="alert alert-danger" role="alert">
            {summary.map((msg, i) => (
              <p key={i} className={i === summary.length - 1 ? 'mb-0' : undefined}>
                {msg}
              </p>
            ))}
          </div>
        )}

        {uploading && (
          <div id="progress-container" className="progress mb-3">
            <div
              id="progress-bar"
              className={`progress-bar${complete ? ' bg-success' : ''}`}
              role="progressbar"
              style={{ width: `${complete ? 100 : percent}%` }}
              aria-valuenow={complete ? 100 : percent}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              {complete ? 'Done' : `${percent}%`}
            </div>
          </div>
        )}

        <button type="submit" id="upload-button" className="btn btn-primary btn-lg fs-6 me-2" disabled={uploading}>
          {uploading ? 'Uploading…' : 'Upload track'}
        </button>
        <button type="button" className="btn btn-secondary btn-lg fs-6" onClick={uploading ? cancelUpload : goBack}>
          Cancel
        </button>
      </form>
    </div>
  );
}
