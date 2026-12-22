// Port of partials/transcript_status.html.

import type { TranscriptStatus } from '../../api/types';

const badgeClass: Record<Exclude<TranscriptStatus, 'none'>, string> = {
  completed: 'text-success',
  failed: 'text-danger',
  pending: 'text-muted',
  processing: 'text-warning',
};

export default function TranscriptStatusBadge({
  status,
  errorMessage,
}: {
  status: Exclude<TranscriptStatus, 'none'>;
  errorMessage?: string | null;
}) {
  // Stopped on request is not an error.
  if (status === 'failed' && /^cancel/i.test(errorMessage ?? '')) return <span className="badge status-badge text-muted">Canceled</span>;
  const label = status.charAt(0).toUpperCase() + status.slice(1);
  return (
    <>
      <span className={`badge status-badge ${badgeClass[status]}`}>
        {label}
        {status === 'processing' && '...'}
      </span>
      {status === 'failed' && errorMessage && <span className="ms-1 text-danger">{errorMessage}</span>}
    </>
  );
}
