// Compact Bootstrap pager (port of partials/pagination.html): arrows for
// first/previous/next/last and an elided window of page numbers
// (1 … 19 20 21 … 42), so it stays one short row however many pages there
// are. Hidden when there is only one page. Page links are router <Link>s, so
// paging never reloads the page (and never stops playback).

import { Link } from 'react-router';

export interface PaginationProps {
  page: number;
  numPages: number;
  hasPrevious: boolean;
  hasNext: boolean;
  /** Link target for a page, e.g. "?search=x&page=3". */
  hrefFor: (page: number) => string;
  ariaLabel?: string;
  /** Extra classes on the <ul>. */
  className?: string;
}

/** Django's Paginator.ELLIPSIS. */
export const ELLIPSIS = '…';

/**
 * Port of Django's Paginator.get_elided_page_range(number, on_each_side,
 * on_ends): every page when there are few, otherwise the first/last
 * `onEnds` pages, `onEachSide` pages around the current one, and ELLIPSIS
 * for the gaps. The partial uses on_each_side=1, on_ends=1.
 */
export function elidedPageRange(
  page: number,
  numPages: number,
  onEachSide = 1,
  onEnds = 1,
): (number | typeof ELLIPSIS)[] {
  const total = Math.max(numPages, 1);
  const number = Math.min(Math.max(page, 1), total);
  const range = (from: number, to: number) => Array.from({ length: Math.max(to - from + 1, 0) }, (_, i) => from + i);

  if (total <= (onEachSide + onEnds) * 2) return range(1, total);

  const out: (number | typeof ELLIPSIS)[] = [];
  if (number > 1 + onEachSide + onEnds + 1) {
    out.push(...range(1, onEnds), ELLIPSIS, ...range(number - onEachSide, number));
  } else {
    out.push(...range(1, number));
  }
  if (number < total - onEachSide - onEnds - 1) {
    out.push(...range(number + 1, number + onEachSide), ELLIPSIS, ...range(total - onEnds + 1, total));
  } else {
    out.push(...range(number + 1, total));
  }
  return out;
}

function ArrowLink({ to, symbol, label, disabled }: { to: string; symbol: string; label: string; disabled: boolean }) {
  return (
    <li className={`page-item${disabled ? ' disabled' : ''}`}>
      {disabled ? (
        <span className="page-link" aria-hidden="true">
          {symbol}
        </span>
      ) : (
        <Link className="page-link" to={to} aria-label={label} title={label}>
          {symbol}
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
  if (numPages <= 1) return null;
  return (
    <nav aria-label={ariaLabel}>
      <ul className={`pagination pagination-sm flex-wrap justify-content-center${className ? ` ${className}` : ''}`}>
        <ArrowLink to={hrefFor(1)} symbol="«" label="First page" disabled={!hasPrevious} />
        <ArrowLink to={hrefFor(page - 1)} symbol="‹" label="Previous page" disabled={!hasPrevious} />
        {elidedPageRange(page, numPages).map((i, idx) =>
          i === page ? (
            <li key={idx} className="page-item active" aria-current="page">
              <span className="page-link">{i}</span>
            </li>
          ) : i === ELLIPSIS ? (
            <li key={idx} className="page-item disabled">
              <span className="page-link">{i}</span>
            </li>
          ) : (
            <li key={idx} className="page-item">
              <Link className="page-link" to={hrefFor(i)}>
                {i}
              </Link>
            </li>
          ),
        )}
        <ArrowLink to={hrefFor(page + 1)} symbol="›" label="Next page" disabled={!hasNext} />
        <ArrowLink to={hrefFor(numPages)} symbol="»" label="Last page" disabled={!hasNext} />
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
