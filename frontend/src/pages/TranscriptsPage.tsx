// Transcripts dashboard (port of transcript_list.html): every transcript of
// the user's tracks, newest first, 20 per page, with status badges, local
// timestamps and the per-row actions (edit track, export, cancel, retry).
// While any row on the page is pending or processing, the page is re-fetched
// every 5 s so statuses and actions update without a reload.

import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { listTranscripts } from '../api/endpoints';
import type { Paginated, Transcript, TranscriptListItem } from '../api/types';
import Pagination, { pageHref } from '../components/tracks/Pagination';
import { isTranscriptActive, TranscriptActionsDropdown } from '../components/tracks/TranscriptActions';
import TranscriptStatusBadge from '../components/tracks/TranscriptStatusBadge';
import { formatDateTime } from '../lib/format';

const POLL_INTERVAL_MS = 5000;

export default function TranscriptsPage() {
  const [searchParams] = useSearchParams();
  const page = Math.max(1, parseInt(searchParams.get('page') ?? '1', 10) || 1);

  const [data, setData] = useState<Paginated<TranscriptListItem> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    listTranscripts(page)
      .then((res) => {
        if (cancelled) return;
        setData(res);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error && err.message ? err.message : 'Could not load transcripts.');
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [page, reloadKey]);

  const anyActive = data?.results.some((item) => isTranscriptActive(item.transcript.status)) ?? false;

  // Poll while something on this page is queued or running. Failures are
  // logged only; the next tick tries again.
  useEffect(() => {
    if (!anyActive) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      listTranscripts(page)
        .then((res) => !cancelled && setData(res))
        .catch((err: unknown) => console.error('Error polling status:', err));
    }, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [anyActive, page]);

  // Cancel/retry return the updated transcript; swap it into its row.
  const onTranscriptChange = useCallback((updated: Transcript) => {
    setData(
      (d) =>
        d && {
          ...d,
          results: d.results.map((item) =>
            item.track.id === updated.track_id
              ? { track: { ...item.track, transcript_status: updated.status }, transcript: updated }
              : item,
          ),
        },
    );
  }, []);

  return (
    <>
      <h2>Transcripts Dashboard</h2>

      {error && (
        <div className="alert alert-danger d-flex justify-content-between align-items-center" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-sm btn-outline-danger" onClick={() => setReloadKey((k) => k + 1)}>
            Retry
          </button>
        </div>
      )}

      {!data && loading ? (
        <div className="text-center my-5">
          <div className="spinner-border text-secondary" role="status">
            <span className="visually-hidden">Loading...</span>
          </div>
        </div>
      ) : (
        data && (
          <div className="table-responsive" style={{ opacity: loading ? 0.6 : 1 }}>
            <table className="table table-striped">
              <thead>
                <tr>
                  <th>Track</th>
                  <th>Status</th>
                  <th>Created</th>
                  <th>Processing Started</th>
                  <th>Updated</th>
                  <th className="text-end">Actions</th>
                </tr>
              </thead>
              <tbody>
                {data.results.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="text-center">
                      No transcripts found.
                    </td>
                  </tr>
                ) : (
                  data.results.map(({ track, transcript }) => (
                    <tr key={track.id} data-track-id={track.id}>
                      <td>{track.name}</td>
                      <td className="status-cell">
                        <TranscriptStatusBadge status={transcript.status} errorMessage={transcript.error_message} />
                      </td>
                      <td>{formatDateTime(transcript.created_at)}</td>
                      <td>{formatDateTime(transcript.processing_started_at)}</td>
                      <td>{formatDateTime(transcript.updated_at)}</td>
                      <td className="text-end actions-cell">
                        <TranscriptActionsDropdown
                          trackId={track.id}
                          status={transcript.status}
                          exportUrl={transcript.export_url}
                          showEditTrack
                          onChange={onTranscriptChange}
                        />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            {data.num_pages > 1 && (
              <Pagination
                page={data.page}
                numPages={data.num_pages}
                hasPrevious={data.has_previous}
                hasNext={data.has_next}
                hrefFor={(p) => pageHref(searchParams, p)}
                ariaLabel="Transcript pagination"
                className=""
              />
            )}
          </div>
        )
      )}
    </>
  );
}
