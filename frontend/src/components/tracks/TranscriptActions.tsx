// Transcript actions (port of partials/transcript_actions.html and the
// cancel/retry handlers from transcript_list.html / edit_track.html).
//
// - TranscriptActionsDropdown: the kebab dropdown used in the transcripts
//   table and on the edit-track page.
// - TranscriptMenuItems: the same actions as list-group items, for the track
//   menu modal.
// - useTranscriptActions: the cancel/retry calls with their confirm + toasts.

import { useCallback, useState } from 'react';
import { Dropdown } from 'react-bootstrap';
import { Link } from 'react-router';
import { ApiError } from '../../api/client';
import { cancelTranscript, requestTranscript } from '../../api/endpoints';
import type { Transcript, TranscriptStatus } from '../../api/types';
import { useToast } from '../Toasts';

/**
 * Export URL for a completed transcript. The Track DTO has no export_url
 * (only Transcript does), so the track menu builds it from the Django route.
 */
export function transcriptExportUrl(trackId: number): string {
  return `/track/${trackId}/transcript/export/`;
}

export const isTranscriptActive = (status: TranscriptStatus) => status === 'pending' || status === 'processing';

export function useTranscriptActions(trackId: number, onChange: (transcript: Transcript) => void) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const cancel = useCallback(async () => {
    if (!window.confirm('Are you sure you want to cancel the transcription?')) return;
    setBusy(true);
    try {
      const { transcript } = await cancelTranscript(trackId);
      onChange(transcript);
      toast('Transcription cancelled.', 'success');
    } catch (err) {
      toast(err instanceof ApiError && err.status !== 0 ? err.message : 'Unable to cancel transcription.', 'error');
    } finally {
      setBusy(false);
    }
  }, [trackId, onChange, toast]);

  const retry = useCallback(async () => {
    setBusy(true);
    try {
      const { transcript } = await requestTranscript(trackId);
      onChange(transcript);
      toast('Transcription retry requested.', 'success');
    } catch {
      toast('Unable to retry transcription.', 'error');
    } finally {
      setBusy(false);
    }
  }, [trackId, onChange, toast]);

  return { cancel, retry, busy };
}

export interface TranscriptActionsProps {
  trackId: number;
  status: TranscriptStatus;
  /** Transcript.export_url when known; otherwise built from the track id. */
  exportUrl?: string | null;
  /** Show the "Edit track" link (transcripts table yes, edit page no). */
  showEditTrack?: boolean;
  /** Receives the updated transcript after cancel/retry. */
  onChange: (transcript: Transcript) => void;
}

export function TranscriptActionsDropdown({ trackId, status, exportUrl, showEditTrack, onChange }: TranscriptActionsProps) {
  const { cancel, retry, busy } = useTranscriptActions(trackId, onChange);
  const canExport = status === 'completed';
  const canCancel = isTranscriptActive(status);
  const canRetry = status === 'failed';
  if (!showEditTrack && !canExport && !canCancel && !canRetry) return null;

  return (
    <Dropdown align="end" className="transcript-actions-dropdown d-inline-block">
      {/* bsPrefix swaps out .dropdown-toggle, which would add a caret. */}
      <Dropdown.Toggle
        variant="outline-secondary"
        size="sm"
        className="btn-circle"
        bsPrefix="transcript-actions-toggle"
        aria-label="Transcript actions"
        disabled={busy}
      >
        <i className="fas fa-ellipsis-v"></i>
      </Dropdown.Toggle>
      {/* Fixed positioning so the menu isn't clipped by .table-responsive. */}
      <Dropdown.Menu popperConfig={{ strategy: 'fixed' }}>
        {showEditTrack && (
          <Dropdown.Item as={Link} to={`/track/${trackId}/edit/`}>
            <i className="fas fa-edit me-2"></i>Edit track
          </Dropdown.Item>
        )}
        {canExport && (
          <Dropdown.Item href={exportUrl || transcriptExportUrl(trackId)}>
            <i className="fas fa-file-export me-2"></i>Export transcript SRT
          </Dropdown.Item>
        )}
        {canCancel && (
          <Dropdown.Item as="button" type="button" className="text-danger" onClick={() => void cancel()}>
            <i className="fas fa-ban me-2"></i>Cancel transcription
          </Dropdown.Item>
        )}
        {canRetry && (
          <Dropdown.Item as="button" type="button" onClick={() => void retry()}>
            <i className="fas fa-rotate-right me-2"></i>Retry transcription
          </Dropdown.Item>
        )}
      </Dropdown.Menu>
    </Dropdown>
  );
}

/**
 * Transcript actions as list-group items for the track menu. Renders nothing
 * when the transcript has no applicable action (no transcript at all).
 * `onNavigate` is called when a real link (export) is followed, so the menu
 * can close itself.
 */
export function TranscriptMenuItems({
  trackId,
  status,
  onChange,
  onNavigate,
}: {
  trackId: number;
  status: TranscriptStatus;
  onChange: (transcript: Transcript) => void;
  onNavigate?: () => void;
}) {
  const { cancel, retry, busy } = useTranscriptActions(trackId, onChange);
  if (status === 'completed') {
    return (
      <a className="list-group-item list-group-item-action" href={transcriptExportUrl(trackId)} onClick={onNavigate}>
        <i className="fas fa-file-export me-2"></i> Export transcript SRT
      </a>
    );
  }
  if (isTranscriptActive(status)) {
    return (
      <button
        type="button"
        className="list-group-item list-group-item-action text-danger"
        disabled={busy}
        onClick={() => void cancel()}
      >
        <i className="fas fa-ban me-2"></i> Cancel transcription
      </button>
    );
  }
  if (status === 'failed') {
    return (
      <button type="button" className="list-group-item list-group-item-action" disabled={busy} onClick={() => void retry()}>
        <i className="fas fa-rotate-right me-2"></i> Retry transcription
      </button>
    );
  }
  return null;
}
