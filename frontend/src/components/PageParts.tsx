// Small pieces most pages share: empty and error states, loading skeletons,
// type chips and the search-and-filter bar.

import { useState, type ReactNode } from 'react';
import type { TrackType } from '../api/types';
import { TRACK_TYPES } from '../lib/media';

export function EmptyState({
  icon,
  title,
  children,
  actions,
}: {
  /** Font Awesome icon name, e.g. "fa-music". */
  icon: string;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="empty">
      <i className={`fas ${icon}`} aria-hidden="true"></i>
      <h2>{title}</h2>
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

/** All / Music / Podcasts / Audiobooks. */
export function TypeChips({ value, onChange }: { value: TrackType | ''; onChange: (type: TrackType | '') => void }) {
  return (
    <div className="chips" role="group" aria-label="Type">
      {[{ value: '' as const, plural: 'All' }, ...TRACK_TYPES].map((t) => (
        <button key={t.value} type="button" className="chip" aria-pressed={value === t.value} onClick={() => onChange(t.value)}>
          {t.plural}
        </button>
      ))}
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
 * Search, type chips and more filters. The extra filters are always open on a
 * wide screen; on a phone a button opens them, so the list itself is what you
 * see first.
 */
export function FilterBar({
  search,
  type,
  activeCount,
  children,
}: {
  search: ReactNode;
  type: ReactNode;
  /** How many of the extra filters are set (shown on the button). */
  activeCount: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <form className="filters" role="search" onSubmit={(e) => e.preventDefault()}>
      <div className="filters-top">
        {search}
        <button
          type="button"
          className="btn btn-secondary filters-toggle"
          aria-expanded={open}
          aria-controls="more-filters"
          onClick={() => setOpen((o) => !o)}
        >
          <i className="fas fa-sliders me-2" aria-hidden="true"></i>Filter{activeCount > 0 && ` (${activeCount})`}
        </button>
      </div>
      {type}
      <div id="more-filters" className={`filters-more${open ? ' open' : ''}`}>
        {children}
      </div>
    </form>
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
