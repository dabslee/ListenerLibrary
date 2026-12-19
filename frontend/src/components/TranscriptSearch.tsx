// Transcript text search box with its results dropdown (the library page
// searches every reachable transcript; the playlist page passes playlistId;
// the playlists page passes inPlaylists, and each hit names its playlist).
// Queries need 2+ characters; typing is debounced and each new query aborts
// the previous request.

import { useEffect, useRef, useState } from 'react';
import { searchTranscripts } from '../api/endpoints';
import type { TranscriptSearchHit } from '../api/types';
import { highlightText } from '../lib/highlight';
import TrackIcon from './tracks/TrackIcon';

const SEARCH_DEBOUNCE_MS = 300;

interface Props {
  /** Limit the search to one playlist's tracks. */
  playlistId?: number;
  /** Limit the search to tracks in the user's playlists; hits carry `playlist`. */
  inPlaylists?: boolean;
  /** Called with the chosen hit (the dropdown closes first). */
  onPick(hit: TranscriptSearchHit): void;
  /** Extra classes for the wrapper (e.g. grid column classes). */
  className?: string;
}

export default function TranscriptSearch({ playlistId, inPlaylists, onPick, className }: Props) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<TranscriptSearchHit[] | null>(null);
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (query.length < 2) {
      setOpen(false);
      setResults(null);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      searchTranscripts(query, { playlistId, inPlaylists }, { signal: controller.signal })
        .then((hits) => {
          setResults(hits);
          setOpen(true);
        })
        .catch((err: unknown) => {
          if (err instanceof DOMException && err.name === 'AbortError') return;
          console.error('Error fetching transcripts:', err);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, playlistId, inPlaylists]);

  // Close the dropdown when clicking outside the box.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  return (
    <div className={`position-relative${className ? ` ${className}` : ''}`} ref={boxRef}>
      <label htmlFor="transcript-search-input" className="form-label">
        Transcript Search
      </label>
      <input
        type="text"
        id="transcript-search-input"
        className="form-control"
        placeholder="Transcript text..."
        autoComplete="off"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onFocus={() => results && query.length >= 2 && setOpen(true)}
        onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
      />
      {open && results && (
        <div
          className="dropdown-menu w-100 shadow"
          style={{ display: 'block', maxHeight: 300, overflowY: 'auto' }}
          role="listbox"
        >
          {results.length === 0 ? (
            <div className="dropdown-item text-muted py-2">No results found</div>
          ) : (
            results.map((hit, i) => (
              <button
                key={`${hit.track.id}-${hit.playlist?.id ?? ''}-${hit.start_time}-${i}`}
                type="button"
                className="dropdown-item d-flex align-items-center gap-2 py-2"
                style={{ whiteSpace: 'normal' }}
                onClick={() => {
                  setOpen(false);
                  onPick(hit);
                }}
              >
                <div className="flex-shrink-0">
                  <TrackIcon iconUrl={hit.track.icon_url} name={hit.track.name} size={32} radius={4} />
                </div>
                <div className="flex-grow-1" style={{ minWidth: 0 }}>
                  <div className="d-flex justify-content-between align-items-baseline">
                    <strong className="text-truncate" style={{ maxWidth: 150 }}>
                      {hit.track.name}
                    </strong>
                    <small className="text-primary ms-2">{hit.start_time_formatted}</small>
                  </div>
                  {hit.playlist && (
                    <div className="small text-muted text-truncate">
                      <i className="fas fa-list me-1"></i>
                      {hit.playlist.name}
                    </div>
                  )}
                  <div className="small text-muted" style={{ wordWrap: 'break-word' }}>
                    {highlightText(hit.text, query)}
                  </div>
                </div>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
