// Bootstrap pager (port of partials/pagination.html). Page links are router
// <Link>s, so paging never reloads the page (and never stops playback).

import { Link } from 'react-router';

export interface PaginationProps {
  page: number;
  numPages: number;
  hasPrevious: boolean;
  hasNext: boolean;
  /** Link target for a page, e.g. "?search=x&page=3". */
  hrefFor: (page: number) => string;
  ariaLabel?: string;
  /** Extra classes on the <ul> (the track list uses "mt-4"). */
  className?: string;
}

function PageLink({ to, label, disabled }: { to: string; label: string; disabled: boolean }) {
  return (
    <li className={`page-item${disabled ? ' disabled' : ''}`}>
      {disabled ? (
        <span className="page-link">{label}</span>
      ) : (
        <Link className="page-link" to={to}>
          {label}
        </Link>
      )}
    </li>
  );
}

export default function Pagination({
  page,
  numPages,
  hasPrevious,
  hasNext,
  hrefFor,
  ariaLabel = 'Page navigation',
  className = 'mt-4',
}: PaginationProps) {
  // Django's paginator reports one (empty) page for an empty result.
  const pages = Array.from({ length: Math.max(numPages, 1) }, (_, i) => i + 1);
  return (
    <nav aria-label={ariaLabel}>
      <ul className={`pagination justify-content-center${className ? ` ${className}` : ''}`}>
        <PageLink to={hrefFor(1)} label="« First" disabled={!hasPrevious} />
        <PageLink to={hrefFor(page - 1)} label="Previous" disabled={!hasPrevious} />
        {pages.map((i) =>
          i === page ? (
            <li key={i} className="page-item active" aria-current="page">
              <span className="page-link">{i}</span>
            </li>
          ) : (
            <li key={i} className="page-item">
              <Link className="page-link" to={hrefFor(i)}>
                {i}
              </Link>
            </li>
          ),
        )}
        <PageLink to={hrefFor(page + 1)} label="Next" disabled={!hasNext} />
        <PageLink to={hrefFor(numPages)} label="Last »" disabled={!hasNext} />
      </ul>
    </nav>
  );
}

/** hrefFor helper: the current query string with `page` replaced (page 1 drops it). */
export function pageHref(params: URLSearchParams, page: number): string {
  const sp = new URLSearchParams(params);
  if (page > 1) sp.set('page', String(page));
  else sp.delete('page');
  const s = sp.toString();
  return s ? `?${s}` : '?';
}
