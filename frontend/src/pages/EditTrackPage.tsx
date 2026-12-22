// Edit a track: the track form, plus transcript
// management (status + actions, upload an SRT, request auto-transcription),
// with the status polled while a transcription is pending or processing.

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError } from '../api/client';
import { getTrack, requestTranscript, updateTrack, uploadTranscript } from '../api/endpoints';
import type { Track, Transcript } from '../api/types';
import { EmptyState, RowsSkeleton } from '../components/PageParts';
import { useToast } from '../components/Toasts';
import TrackFields, { summaryErrors, type TrackFieldValues } from '../components/tracks/TrackFields';
import { isTranscriptActive, TranscriptActionsDropdown } from '../components/tracks/TranscriptActions';
import TranscriptStatusBadge from '../components/tracks/TranscriptStatusBadge';
import { renewSavedTrack } from '../offline';
import { useGoBack } from '../lib/useGoBack';
import { useLeaveWarning } from '../lib/useLeaveWarning';
import { usePolling } from '../lib/usePolling';
import { usePlayerActions } from '../player/context';
import { useShowErrors } from '../lib/useShowErrors';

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
    if (status === 'completed' && !window.confirm('Replace the current transcript with an automatic one?')) return;
    setBusy(true);
    try {
      const { transcript: t } = await requestTranscript(trackId);
      applyLocal(t);
      toast('Transcription requested.', 'success');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Couldn't start the transcription.", 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel" id="transcript-status-container">
      <h2>Transcript</h2>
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
        </>
      )}

      <form className="mb-3" onSubmit={(e) => void onUpload(e)}>
        <div className="mb-3">
          <label className="form-label" htmlFor="id_source_file">
            Upload a file (.srt)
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
        <button type="submit" className="btn btn-secondary" disabled={busy || !srt}>
          Upload transcript
        </button>
      </form>

      <form className="mt-3" onSubmit={(e) => void onRequest(e)}>
        <button type="submit" className="btn btn-secondary" disabled={busy || active}>
          {status === 'pending' ? 'Queued…' : status === 'processing' ? 'Transcribing…' : 'Transcribe automatically'}
        </button>
      </form>
    </section>
  );
}

export default function EditTrackPage() {
  const { id } = useParams();
  const trackId = Number(id);
  const goBack = useGoBack('/tracks/');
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
  const { syncTrack } = usePlayerActions();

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
          err instanceof ApiError ? (err.status === 404 ? 'Track not found.' : err.message) : "Couldn't load the track.",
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
      const { track: saved } = await updateTrack(trackId, form);
      syncTrack(saved);
      if (file) void renewSavedTrack(saved).catch(() => {});
      toast('Track updated.', 'success');
      goBack();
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

  const formRef = useRef<HTMLFormElement>(null);
  useShowErrors(formRef, errors);
  const changed =
    !!track && (!!file || !!icon || values.name !== track.name || values.artist !== (track.artist ?? '') || values.type !== track.type);
  useLeaveWarning(changed ? 'Leave without saving your changes?' : null);

  if (loadError) {
    return (
      <EmptyState
        isPage
        icon="fa-music"
        title={loadError}
        actions={
          <Link to="/tracks/" className="btn btn-primary">
            All tracks
          </Link>
        }
      />
    );
  }

  if (!track) {
    return (
      <div className="page-narrow">
        <RowsSkeleton rows={5} />
      </div>
    );
  }

  const summary = summaryErrors(errors, errorMessage);

  return (
    <div className="page-narrow">
      <div className="page-head">
        <h1>Edit track</h1>
      </div>
      <section className="panel">
        <form ref={formRef} onSubmit={(e) => void onSubmit(e)}>
          <TrackFields
            values={values}
            onChange={setValues}
            onFile={setFile}
            onIcon={setIcon}
            editing
            currentIcon={track.icon_url}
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

          <div className="d-flex flex-wrap gap-2">
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving…' : 'Save changes'}
            </button>
            <button type="button" className="btn btn-secondary" onClick={goBack}>
              Cancel
            </button>
          </div>
        </form>
      </section>
      <TranscriptCard trackId={trackId} transcript={transcript} onChange={onTranscriptChange} />
    </div>
  );
}
