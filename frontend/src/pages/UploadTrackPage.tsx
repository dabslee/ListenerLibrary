// Upload a track (port of upload_track.html): track fields, optional SRT
// transcript or auto-transcription request, and an XHR progress bar.

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { ApiError } from '../api/client';
import type { Track } from '../api/types';
import { useToast } from '../components/Toasts';
import FieldErrors from '../components/FieldErrors';
import TrackFields, { summaryErrors, type TrackFieldValues } from '../components/tracks/TrackFields';
import { uploadWithProgress } from '../lib/upload';

export default function UploadTrackPage() {
  const navigate = useNavigate();
  const toast = useToast();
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

  // Leaving the page cancels the upload (as a full page unload did before);
  // warn before closing or reloading the tab mid-upload.
  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => {
    if (!uploading) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [uploading]);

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

    const controller = new AbortController();
    abortRef.current = controller;
    setUploading(true);
    setPercent(0);
    setErrors({});
    setErrorMessage(null);
    try {
      await uploadWithProgress<{ track: Track }>(
        '/api/tracks/',
        form,
        (p) => p.fraction != null && setPercent(Math.round(p.fraction * 100)),
        controller.signal,
      );
      setComplete(true);
      toast('Track uploaded successfully!', 'success');
      navigate('/');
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

  const summary = summaryErrors(errors, errorMessage);

  return (
    <div className="row justify-content-center">
      <div className="col-md-8">
        <h2 className="mb-4">Upload a New Track</h2>
        <form id="upload-form" onSubmit={(e) => void onSubmit(e)}>
          <TrackFields
            values={values}
            onChange={setValues}
            onFile={onFile}
            onIcon={setIcon}
            errors={errors}
            disabled={uploading}
          />

          <h5 className="mb-3 mt-5">Transcript (optional)</h5>
          <fieldset disabled={uploading}>
            <div className="mb-3">
              <label className="form-label" htmlFor="id_source_file">
                Upload Existing Transcript (SRT)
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
                Request Auto-Transcription
              </label>
            </div>
          </fieldset>

          {summary.length > 0 && (
            <div id="error-container" className="alert alert-danger mt-3" role="alert">
              {summary.map((msg, i) => (
                <p key={i} className={i === summary.length - 1 ? 'mb-0' : undefined}>
                  {msg}
                </p>
              ))}
            </div>
          )}

          {uploading && (
            <div id="progress-container" className="progress mt-3">
              <div
                id="progress-bar"
                className={`progress-bar${complete ? ' bg-success' : ''}`}
                role="progressbar"
                style={{ width: `${complete ? 100 : percent}%` }}
                aria-valuenow={complete ? 100 : percent}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                {complete ? 'Upload Complete!' : `${percent}%`}
              </div>
            </div>
          )}

          <button type="submit" id="upload-button" className="btn btn-primary mt-3" disabled={uploading}>
            {uploading ? 'Uploading...' : 'Upload Track'}
          </button>
        </form>
      </div>
    </div>
  );
}
