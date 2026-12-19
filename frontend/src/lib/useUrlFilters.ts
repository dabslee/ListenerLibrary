// URL-backed list filters, shared by the tracks and playlists pages: filters,
// sort, search and page live in the query string, so they survive reloads
// and work with back/forward.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

const SEARCH_DEBOUNCE_MS = 300;

export function useUrlFilters() {
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSearch = searchParams.get('search') ?? '';
  const page = Math.max(1, parseInt(searchParams.get('page') ?? '1', 10) || 1);

  /** Update URL params; any filter change goes back to page 1. */
  const updateParams = useCallback(
    (changes: Record<string, string>, opts: { replace?: boolean } = {}) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(changes)) {
            if (v) next.set(k, v);
            else next.delete(k);
          }
          next.delete('page');
          return next;
        },
        { replace: opts.replace },
      );
    },
    [setSearchParams],
  );

  // Search box: typing updates the input immediately and the URL after a
  // pause. lastCommitted tells our own URL writes apart from back/forward, so
  // an in-flight debounce never clobbers what the user is still typing.
  const [searchInput, setSearchInput] = useState(urlSearch);
  const lastCommitted = useRef(urlSearch);
  useEffect(() => {
    if (urlSearch !== lastCommitted.current) {
      lastCommitted.current = urlSearch;
      setSearchInput(urlSearch);
    }
  }, [urlSearch]);
  useEffect(() => {
    if (searchInput === lastCommitted.current) return;
    const timer = window.setTimeout(() => {
      lastCommitted.current = searchInput;
      updateParams({ search: searchInput }, { replace: true });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput, updateParams]);

  return { searchParams, urlSearch, page, updateParams, searchInput, setSearchInput };
}
