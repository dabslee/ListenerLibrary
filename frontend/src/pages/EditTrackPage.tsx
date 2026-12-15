// Edit a track (port of edit_track.html): the track form, plus transcript
// management (status + actions, upload an SRT, request auto-transcription),
// with the status polled while a transcription is pending or processing.

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiError } from '../api/client';
import { getTrack, requestTranscript, updateTrack, uploadTranscript } from '../api/endpoints';
import type { Track, Transcript } from '../api/types';
import { useToast } from '../components/Toasts';
import TrackFields, { summaryErrors, type TrackFieldValues } from '../components/tracks/TrackFields';
import { isTranscriptActive, TranscriptActionsDropdown } from '../components/tracks/TranscriptActions';
import TranscriptStatusBadge from '../components/tracks/TranscriptStatusBadge';
import { usePolling } from '../lib/usePolling';

const POLL_INTERVAL_MS = 5000;

function TranscriptCard({
  trackId,
  transcript,
  onChange,
}: {
  trackId: number;
  transcript: Transcript | null;
  onChange: (t: Transcript | null) => void;
}) {
  const toast = useToast();
  const [srt, setSrt] = useState<File | null>(null);
  const [srtKey, setSrtKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const status = transcript?.status;
  const active = status ? isTranscriptActive(status) : false;

  // Poll while the transcription is queued or running. Local changes (upload,
  // request, cancel, retry) go through applyLocal, which drops any poll that
  // was already out so its older status can't overwrite theirs.
  const fetchTrack = useCallback(() => getTrack(trackId), [trackId]);
  const invalidatePolls = usePolling(active, POLL_INTERVAL_MS, fetchTrack, (r) => onChange(r.transcript));
  const applyLocal = useCallback(
    (t: Transcript | null) => {
      invalidatePolls();
      onChange(t);
    },
    [invalidatePolls, onChange],
  );

  const onUpload = async (e: FormEvent) => {
    e.preventDefault();
    if (!srt) return;
    setBusy(true);
    try {
      const { transcript: t } = await uploadTranscript(trackId, srt);
      applyLocal(t);
      setSrt(null);
      setSrtKey((k) => k + 1);
      // An invalid SRT is stored as a failed transcript with the reason.
      if (t.status === 'failed') toast(t.error_message || 'Transcript upload failed.', 'error');
      else toast('Transcript uploaded.', 'success');
    } catch (err) {
      toast(err instanceof ApiError ? err.allMessages.join(' ') : 'Transcript upload failed.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const onRequest = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const { transcript: t } = await requestTranscript(trackId);
      applyLocal(t);
      toast('Auto-transcription requested.', 'success');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Unable to request transcription.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card">
      <div className="card-header">
        <h4 className="mb-0">Transcript</h4>
      </div>
      <div className="card-body" id="transcript-status-container">
        {transcript && (
          <>
            <div className="mb-3 status-container d-flex justify-content-between align-items-center">
              <div>
                <strong>Status:</strong>{' '}
                <span className="status-cell">
                  <TranscriptStatusBadge status={transcript.status} errorMessage={transcript.error_message} />
                </span>
              </div>
              <div className="actions-cell">
                <TranscriptActionsDropdown
                  trackId={trackId}
                  status={transcript.status}
                  exportUrl={transcript.export_url}
                  onChange={applyLocal}
                />
              </div>
            </div>
            <hr />
          </>
        )}

        <h5>Manage Transcript</h5>
        <form className="mb-3" onSubmit={(e) => void onUpload(e)}>
          <div className="mb-3">
            <label className="form-label" htmlFor="id_source_file">
              Upload Existing Transcript (SRT)
            </label>
            <input
              key={srtKey}
              type="file"
              id="id_source_file"
              accept=".srt"
              className="form-control"
              onChange={(e) => setSrt(e.target.files?.[0] ?? null)}
            />
          </div>
          <button type="submit" className="btn btn-secondary w-100" disabled={busy || !srt}>
            Upload File
          </button>
        </form>

        <div className="text-center">
          <span className="text-muted">OR</span>
        </div>

        <form className="mt-3" onSubmit={(e) => void onRequest(e)}>
          <button type="submit" className="btn btn-secondary w-100" disabled={busy || active}>
            {status === 'pending' ? 'Request Pending...' : status === 'processing' ? 'Processing...' : 'Request Auto-Transcription'}
          </button>
        </form>
      </div>
    </div>
  );
}

export default function EditTrackPage() {
  const { id } = useParams();
  const trackId = Number(id);
  const navigate = useNavigate();
  const toast = useToast();

  const [track, setTrack] = useState<Track | null>(null);
  const [transcript, setTranscript] = useState<Transcript | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [values, setValues] = useState<TrackFieldValues>({ name: '', artist: '', type: '' });
  const [file, setFile] = useState<File | null>(null);
  const [icon, setIcon] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setTrack(null);
    setLoadError(null);
    if (!Number.isInteger(trackId)) {
      setLoadError('Track not found.');
      return;
    }
    getTrack(trackId)
      .then((r) => {
        if (cancelled) return;
        setTrack(r.track);
        setTranscript(r.transcript);
        setValues({ name: r.track.name, artist: r.track.artist ?? '', type: r.track.type });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(
          err instanceof ApiError && err.status === 404 ? 'Track not found.' : err instanceof Error ? err.message : 'Could not load the track.',
        );
      });
    return () => {
      cancelled = true;
    };
  }, [trackId]);

  const onTranscriptChange = useCallback((t: Transcript | null) => setTranscript(t), []);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const form = new FormData();
    form.set('name', values.name);
    form.set('artist', values.artist);
    form.set('type', values.type);
    if (file) form.set('file', file);
    if (icon) form.set('icon', icon);
    setSaving(true);
    setErrors({});
    setErrorMessage(null);
    try {
      await updateTrack(trackId, form);
      toast('Track updated.', 'success');
      navigate('/');
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(err.errors);
        setErrorMessage(err.message);
      } else {
        setErrorMessage('An unexpected error occurred. Please try again.');
      }
      setSaving(false);
    }
  };

  if (loadError) {
    return (
      <div className="row justify-content-center">
        <div className="col-md-8">
          <h2 className="mb-4">Edit Track</h2>
          <div className="alert alert-danger">{loadError}</div>
          <Link to="/" className="btn btn-secondary">
            Back to tracks
          </Link>
        </div>
      </div>
    );
  }

  if (!track) {
    return (
      <div className="text-center my-5">
        <div className="spinner-border text-secondary" role="status">
          <span className="visually-hidden">Loading...</span>
        </div>
      </div>
    );
  }

  const summary = summaryErrors(errors, errorMessage);

  return (
    <div className="row justify-content-center">
      <div className="col-md-8">
        <h2 className="mb-4">Edit Track</h2>

        <div className="card mb-4">
          <div className="card-body">
            <form onSubmit={(e) => void onSubmit(e)}>
              <TrackFields
                values={values}
                onChange={setValues}
                onFile={setFile}
                onIcon={setIcon}
                editing
                errors={errors}
                disabled={saving}
              />

              {summary.length > 0 && (
                <div className="alert alert-danger" role="alert">
                  {summary.map((msg, i) => (
                    <p key={i} className={i === summary.length - 1 ? 'mb-0' : undefined}>
                      {msg}
                    </p>
                  ))}
                </div>
              )}

              <button type="submit" className="btn btn-primary mt-3" disabled={saving}>
                {saving ? 'Saving...' : 'Save Changes'}
              </button>{' '}
              <Link to="/" className="btn btn-secondary mt-3">
                Cancel
              </Link>
            </form>
          </div>
        </div>

        <TranscriptCard trackId={trackId} transcript={transcript} onChange={onTranscriptChange} />
      </div>
    </div>
  );
}
