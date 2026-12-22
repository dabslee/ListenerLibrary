// Transcripts: every transcript of the user's tracks, newest first, 20 per
// page, with its status and actions (edit track, export, cancel, retry).
// While any row on the page is pending or processing, the page is re-fetched
// every 5 s so statuses and actions update without a reload.

import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { listTranscripts } from '../api/endpoints';
import type { Paginated, Transcript, TranscriptListItem } from '../api/types';
import CoverArt from '../components/CoverArt';
import { EmptyState, ErrorAlert, RowsSkeleton } from '../components/PageParts';
import Pagination, { pageHref } from '../components/tracks/Pagination';
import { isTranscriptActive, TranscriptActionsDropdown } from '../components/tracks/TranscriptActions';
import TranscriptStatusBadge from '../components/tracks/TranscriptStatusBadge';
import { formatAgo, formatDateTime } from '../lib/format';
import { usePolling } from '../lib/usePolling';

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

  // Poll while something on this page is queued or running. A poll that was
  // already out when the user canceled/retried is dropped (invalidatePolls),
  // so it can't flip the row back to its old status.
  const fetchPage = useCallback(() => listTranscripts(page), [page]);
  const invalidatePolls = usePolling(anyActive, POLL_INTERVAL_MS, fetchPage, setData);

  // Cancel/retry return the updated transcript; swap it into its row.
  const onTranscriptChange = useCallback((updated: Transcript) => {
    invalidatePolls();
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
  }, [invalidatePolls]);

  return (
    <>
      <div className="page-head">
        <h1>Transcripts</h1>
      </div>

      {error && <ErrorAlert message={error} onRetry={() => setReloadKey((k) => k + 1)} />}

      {!data ? (
        loading && <RowsSkeleton />
      ) : data.results.length === 0 ? (
        <EmptyState icon="fa-align-left" title="No transcripts yet">
          Add one when you upload or edit a track, then read along or search for something you heard.
        </EmptyState>
      ) : (
        <>
          <ul className={`track-list${loading ? ' is-refreshing' : ''}`}>
            {data.results.map(({ track, transcript }) => (
              <li key={track.id} className="track-row" data-track-id={track.id}>
                <Link to={`/track/${track.id}/edit/`} className="track-body pe-2 plain-link">
                  <CoverArt src={track.icon_url} kind={track.type} size={48} />
                  <div className="flex-grow-1 min-w-0">
                    <div className="track-name">{track.name}</div>
                    <div
                      className="track-sub"
                      title={[
                        `Created ${formatDateTime(transcript.created_at)}`,
                        transcript.processing_started_at && `Started ${formatDateTime(transcript.processing_started_at)}`,
                      ]
                        .filter(Boolean)
                        .join('\n')}
                    >
                      <span className="status-cell grow">
                        <TranscriptStatusBadge status={transcript.status} errorMessage={transcript.error_message} />
                      </span>
                      <span>{formatAgo(transcript.updated_at)}</span>
                    </div>
                  </div>
                </Link>
                <div className="actions-cell">
                  <TranscriptActionsDropdown
                    trackId={track.id}
                    status={transcript.status}
                    exportUrl={transcript.export_url}
                    showEditTrack
                    onChange={onTranscriptChange}
                  />
                </div>
              </li>
            ))}
          </ul>
          <Pagination
            page={data.page}
            numPages={data.num_pages}
            hasPrevious={data.has_previous}
            hasNext={data.has_next}
            hrefFor={(p) => pageHref(searchParams, p)}
            ariaLabel="Transcript pagination"
          />
        </>
      )}
    </>
  );
}
