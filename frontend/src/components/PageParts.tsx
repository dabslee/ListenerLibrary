// Small pieces most pages share: empty and error states, loading skeletons,
// and the search-and-filter bar.

import { useEffect, useState, type ReactNode } from 'react';
import type { TrackType } from '../api/types';
import { moveFocus } from '../lib/focus';
import { TRACK_TYPES } from '../lib/media';

export function EmptyState({
  icon,
  title,
  children,
  actions,
  isPage,
}: {
  /** Font Awesome icon name, e.g. "fa-music". */
  icon: string;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  /** It is all the page has, so its title is the page's heading. */
  isPage?: boolean;
}) {
  const Heading = isPage ? 'h1' : 'h2';
  return (
    <div className="empty">
      <i className={`fas ${icon}`} aria-hidden="true"></i>
      <Heading className="h2">{title}</Heading>
      {children && <p>{children}</p>}
      {actions && <div className="empty-actions">{actions}</div>}
    </div>
  );
}

export function ErrorAlert({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="alert alert-danger d-flex justify-content-between align-items-center gap-3" role="alert">
      <span>{message}</span>
      <button type="button" className="btn btn-sm btn-outline-secondary flex-shrink-0" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

const times = (n: number) => Array.from({ length: n }, (_, i) => i);

export function RowsSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div role="status">
      <span className="visually-hidden">Loading…</span>
      {times(rows).map((i) => (
        <div key={i} className="d-flex align-items-center gap-3 py-2">
          <div className="skeleton flex-shrink-0" style={{ width: 48, height: 48 }}></div>
          <div className="flex-grow-1">
            <div className="skeleton mb-2" style={{ height: 14, width: `${35 + ((i * 17) % 35)}%` }}></div>
            <div className="skeleton" style={{ height: 11, width: '22%' }}></div>
          </div>
        </div>
      ))}
    </div>
  );
}

export function CardsSkeleton({ cards = 6, shelf = false }: { cards?: number; shelf?: boolean }) {
  return (
    <div role="status" className={shelf ? 'shelf' : 'card-grid'}>
      {times(cards).map((i) => (
        <div key={i}>
          <div className="skeleton" style={{ aspectRatio: '1' }}></div>
          <div className="skeleton mt-2" style={{ height: 14, width: '80%' }}></div>
          <div className="skeleton mt-2" style={{ height: 11, width: '50%' }}></div>
        </div>
      ))}
      <span className="visually-hidden">Loading…</span>
    </div>
  );
}

export function SearchBox({
  id,
  label,
  value,
  onChange,
  autoFocus,
}: {
  id: string;
  /** Placeholder and accessible name. */
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoFocus?: boolean;
}) {
  return (
    <div className="search-box">
      <i className="fas fa-magnifying-glass" aria-hidden="true"></i>
      <input
        type="search"
        id={id}
        className="form-control"
        placeholder={label}
        aria-label={label}
        autoComplete="off"
        enterKeyHint="search"
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

/**
 * Search, and a button that opens the filters. They open by themselves when
 * something is filtered (a link to an artist's tracks), so it shows why.
 */
export function FilterBar({
  search,
  activeCount,
  onClear,
  children,
}: {
  search: ReactNode;
  /** How many filters are set (shown on the button). */
  activeCount: number;
  onClear: () => void;
  children: ReactNode;
}) {
  const active = activeCount > 0;
  const [open, setOpen] = useState(active);
  useEffect(() => {
    if (active) setOpen(true);
  }, [active]);
  const label = active ? `Filters (${activeCount} on)` : 'Filters';
  return (
    <form className="filters" role="search" onSubmit={(e) => e.preventDefault()}>
      <div className="filters-top">
        {search}
        <button
          type="button"
          className={`icon-btn filters-toggle${open || active ? ' on' : ''}`}
          title="Filters"
          aria-label={label}
          aria-expanded={open}
          aria-controls="filter-panel"
          onClick={() => setOpen((o) => !o)}
        >
          <i className="fas fa-filter" aria-hidden="true"></i>
          {active && (
            <span className="filters-count" aria-hidden="true">
              {activeCount}
            </span>
          )}
        </button>
      </div>
      <div id="filter-panel" hidden={!open}>
        <div className="filters-panel">{children}</div>
        {active && (
          <button type="button" className="btn btn-link filters-clear"
            onClick={() => {
              onClear();
              moveFocus('.filters-toggle');
            }}
          >
            Clear filters
          </button>
        )}
      </div>
    </form>
  );
}

/** All / Music / Podcasts / Audiobooks. */
export function TypeFilter({ value, onChange }: { value: TrackType | ''; onChange: (type: TrackType | '') => void }) {
  return (
    <SelectFilter id="type-filter" label="Type" value={value} onChange={(v) => onChange(v as TrackType | '')}>
      <option value="">All types</option>
      {TRACK_TYPES.map((t) => (
        <option key={t.value} value={t.value}>
          {t.plural}
        </option>
      ))}
    </SelectFilter>
  );
}

export function SelectFilter({
  id,
  label,
  value,
  onChange,
  children,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <div>
      <label htmlFor={id} className="form-label">
        {label}
      </label>
      <select id={id} className="form-select" value={value} onChange={(e) => onChange(e.target.value)}>
        {children}
      </select>
    </div>
  );
}

/** Progress as a thin bar; `fraction` is 0..1. */
export function Meter({ fraction, label, className = '' }: { fraction: number; label: string; className?: string }) {
  const pct = Math.min(100, Math.max(0, fraction * 100 || 0));
  return (
    <div
      className={`meter ${className}`}
      role="progressbar"
      aria-label={label}
      aria-valuenow={Math.round(pct)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div style={{ width: `${pct}%` }}></div>
    </div>
  );
}
