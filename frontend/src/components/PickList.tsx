// Tick what applies in a list that can get long (tracks for a playlist,
// playlists for a track): it scrolls in its own box, with a search, and what
// was ticked when it opened comes first.

import { useMemo, useState } from 'react';
import { errorProps } from './FieldErrors';
import { matches, SEARCH_FROM } from '../lib/search';

export interface PickOption {
  id: number;
  name: string;
  artist?: string | null;
}

interface Props {
  /** Of the list; its errors are in `<FieldErrors id>`. */
  id: string;
  /** What is listed, in lower case: "tracks". */
  what: string;
  /** Name of the checkboxes. */
  name?: string;
  options: readonly PickOption[];
  /** Ids, in the order they were ticked. */
  selected: readonly number[];
  onChange: (selected: number[]) => void;
  /** Offer to tick or clear everything at once. */
  bulk?: boolean;
  errors?: string[];
}

export default function PickList({ id, what, name, options, selected, onChange, bulk = false, errors }: Props) {
  const [query, setQuery] = useState('');
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  // Only as it opens: rows mustn't move while they are being ticked.
  const [first] = useState(selectedSet);
  const ordered = useMemo(() => [...options.filter((o) => first.has(o.id)), ...options.filter((o) => !first.has(o.id))], [options, first]);
  const shown = useMemo(() => ordered.filter((o) => matches(query, o.name, o.artist)), [ordered, query]);
  const invalid = !!errors?.length;

  const toggle = (option: number) => onChange(selectedSet.has(option) ? selected.filter((x) => x !== option) : [...selected, option]);
  const tickShown = () => onChange([...selected, ...shown.map((o) => o.id).filter((o) => !selectedSet.has(o))]);
  const clearShown = () => {
    const ids = new Set(shown.map((o) => o.id));
    onChange(selected.filter((o) => !ids.has(o)));
  };

  return (
    <div>
      {(options.length >= SEARCH_FROM || invalid) && (
        <input
          type="search"
          className={`form-control form-control-sm mb-2${invalid ? ' is-invalid' : ''}`}
          placeholder={`Search ${what}`}
          aria-label={`Search ${what}`}
          {...errorProps(id, errors)}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          // Enter would send the form it is in.
          onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
        />
      )}
      <div className="d-flex justify-content-between align-items-center mb-1 small">
        <span className="text-muted" aria-live="polite">
          {selected.length} of {options.length} selected
        </span>
        {bulk && (
          <span>
            <button type="button" className="btn btn-link btn-sm p-0 me-3" onClick={tickShown} disabled={!shown.length}>
              {query ? 'Select shown' : 'Select all'}
            </button>
            <button type="button" className="btn btn-link btn-sm p-0" onClick={clearShown} disabled={!selected.length}>
              {query ? 'Clear shown' : 'Clear all'}
            </button>
          </span>
        )}
      </div>
      <div
        className={`list-group list-group-flush border rounded pick-list${invalid ? ' border-danger' : ''}`}
        role="group"
        aria-label={what[0].toUpperCase() + what.slice(1)}
        id={id}
      >
        {shown.length === 0 && <div className="list-group-item text-muted">No results</div>}
        {shown.map((o) => (
          <label key={o.id} className="list-group-item list-group-item-action d-flex align-items-center gap-2">
            <input
              type="checkbox"
              className="form-check-input mt-0 flex-shrink-0"
              name={name}
              value={o.id}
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
