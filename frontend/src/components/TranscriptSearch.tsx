// Transcript text search box with its results dropdown (the library page
// searches every reachable transcript; the playlist page passes playlistId;
// the playlists page passes inPlaylists, and each hit names its playlist).
// Queries need 2+ characters; typing is debounced and each new query aborts
// the previous request.

import { useEffect, useRef, useState } from 'react';
import { searchTranscripts } from '../api/endpoints';
import type { TranscriptSearchHit } from '../api/types';
import TranscriptHits from './TranscriptHits';

const SEARCH_DEBOUNCE_MS = 300;

interface Props {
  /** Limit the search to one playlist's tracks. */
  playlistId?: number;
  /** Limit the search to tracks in the user's playlists; hits carry `playlist`. */
  inPlaylists?: boolean;
  /** One rounded box with an icon, to sit beside a SearchBox, rather than a labeled field. */
  pill?: boolean;
  /** Called with the chosen hit (the dropdown closes first). */
  onPick(hit: TranscriptSearchHit): void;
}

const RESULTS_WIDTH = 420;

/** The results are wider than the field: move them left as far as it takes to stay in the window. */
function placeResults(el: HTMLElement | null) {
  const field = el?.parentElement?.getBoundingClientRect();
  if (!el || !field) return;
  const room = document.documentElement.clientWidth - 8 - field.left;
  el.style.left = `${Math.min(0, room - el.offsetWidth)}px`;
}

export default function TranscriptSearch({ playlistId, inPlaylists, onPick, pill }: Props) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<TranscriptSearchHit[] | 'failed' | null>(null);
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
          setResults('failed');
          setOpen(true);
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
    <div className="position-relative" ref={boxRef}>
      {!pill && (
        <label htmlFor="transcript-search-input" className="form-label">
          Search transcripts
        </label>
      )}
      <div className={pill ? 'search-box' : undefined}>
        {pill && <i className="fas fa-align-left" aria-hidden="true"></i>}
        <input
          type="search"
          id="transcript-search-input"
          className="form-control"
          placeholder={pill ? 'Search transcripts' : undefined}
          aria-label="Search transcripts"
          autoComplete="off"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => results && query.length >= 2 && setOpen(true)}
          onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
        />
      </div>
      {open && results && (
        <div ref={placeResults} className="dropdown-menu show p-2" style={{ width: `max(100%, min(${RESULTS_WIDTH}px, 92vw))`, maxHeight: 360, overflowY: 'auto' }}>
          {results === 'failed' ? (
            <div className="text-muted p-2">Search failed. Try again.</div>
          ) : results.length === 0 ? (
            <div className="text-muted p-2">No results</div>
          ) : (
            <TranscriptHits
              hits={results}
              query={query}
              onPick={(hit) => {
                setOpen(false);
                onPick(hit);
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}
