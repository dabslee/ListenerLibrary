import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import type { TrackOption } from '../../api/types';

interface Props {
  options: TrackOption[];
  /** Selected track ids, in the order they will be sent (playlist order). */
  selected: number[];
  onChange(selected: number[]): void;
  invalid?: boolean;
}

/**
 * Searchable checkbox list of the user's tracks (replaces the old
 * Ctrl-click multi-select). Newly ticked tracks go to the end of the order.
 */
export default function TrackPicker({ options, selected, onChange, invalid = false }: Props) {
  const [filter, setFilter] = useState('');
  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => o.name.toLowerCase().includes(q) || (o.artist || '').toLowerCase().includes(q));
  }, [options, filter]);

  const toggle = (id: number) => {
    onChange(selectedSet.has(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  };

  const selectShown = () => {
    onChange([...selected, ...shown.map((o) => o.id).filter((id) => !selectedSet.has(id))]);
  };

  const clearShown = () => {
    const shownIds = new Set(shown.map((o) => o.id));
    onChange(selected.filter((id) => !shownIds.has(id)));
  };

  if (options.length === 0) {
    return (
      <div className={`alert alert-info mb-0${invalid ? ' border-danger' : ''}`}>
        You don't have any tracks yet. <Link to="/upload/" className="alert-link">Upload a track</Link> first.
      </div>
    );
  }

  return (
    <div>
      <input
        type="search"
        className="form-control form-control-sm mb-2"
        placeholder="Filter tracks by name or artist..."
        aria-label="Filter tracks"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      <div className="d-flex justify-content-between align-items-center mb-1 small">
        <span className="text-muted">
          {selected.length} of {options.length} selected
        </span>
        <span>
          <button type="button" className="btn btn-link btn-sm p-0 me-3" onClick={selectShown} disabled={!shown.length}>
            {filter ? 'Select shown' : 'Select all'}
          </button>
          <button type="button" className="btn btn-link btn-sm p-0" onClick={clearShown} disabled={!selected.length}>
            {filter ? 'Clear shown' : 'Clear all'}
          </button>
        </span>
      </div>
      <div
        className={`list-group list-group-flush border rounded${invalid ? ' border-danger' : ''}`}
        style={{ maxHeight: 320, overflowY: 'auto' }}
        id="id_tracks"
      >
        {shown.length === 0 && <div className="list-group-item text-muted">No tracks match "{filter}".</div>}
        {shown.map((o) => (
          <label key={o.id} className="list-group-item list-group-item-action d-flex align-items-center gap-2">
            <input
              type="checkbox"
              className="form-check-input mt-0 flex-shrink-0"
              checked={selectedSet.has(o.id)}
              onChange={() => toggle(o.id)}
            />
            <span className="text-truncate">
              {o.name}
              {o.artist && <small className="text-muted ms-2">{o.artist}</small>}
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}
