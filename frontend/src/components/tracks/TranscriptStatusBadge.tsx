// Port of partials/transcript_status.html.

import type { TranscriptStatus } from '../../api/types';

const badgeClass: Record<Exclude<TranscriptStatus, 'none'>, string> = {
  completed: 'bg-success',
  failed: 'bg-danger',
  pending: 'bg-secondary',
  processing: 'bg-warning text-dark',
};

export default function TranscriptStatusBadge({
  status,
  errorMessage,
}: {
  status: Exclude<TranscriptStatus, 'none'>;
  errorMessage?: string | null;
}) {
  const label = status.charAt(0).toUpperCase() + status.slice(1);
  return (
    <>
      <span className={`badge ${badgeClass[status]}`}>
        {label}
        {status === 'processing' && '...'}
      </span>
      {status === 'failed' && errorMessage && <span className="ms-1 text-danger">{errorMessage}</span>}
    </>
  );
}
