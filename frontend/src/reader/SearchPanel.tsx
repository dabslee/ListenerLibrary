// Find text in the book.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { EbookContent } from '../api/types';
import { bookText, describePlace, MOST_MATCHES, placeOf, searchBook } from './bookText';
import ReaderPanel from './ReaderPanel';
import type { GoTo } from './types';

const DELAY_MS = 150;
const AT_ONCE = 200;

/** What was looked for last, to go on with after going to a result. */
const lastQuery = new WeakMap<EbookContent, string>();

export function Where({ content, sentence }: { content: EbookContent; sentence: number }) {
  const { chapter, location } = describePlace(content, sentence);
  return (
    <span className="reader-where">
      {chapter && <span className="text-truncate">{chapter}</span>}
      <span className="flex-shrink-0 tabular">Location {location.toLocaleString()}</span>
    </span>
  );
}

export function SearchPanel({ content, initialQuery, onGo, onClose }: { content: EbookContent; initialQuery?: string; onGo: GoTo; onClose: () => void }) {
  const [query, setQuery] = useState(() => initialQuery ?? lastQuery.get(content) ?? '');
  const [asked, setAsked] = useState(query);
  const [limit, setLimit] = useState(AT_ONCE);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLOListElement>(null);

  const ask = (text: string) => {
    setAsked(text);
    setLimit(AT_ONCE);
    lastQuery.set(content, text);
  };
  const askRef = useRef(ask);
  useEffect(() => {
    askRef.current = ask;
  });
  useEffect(() => {
    if (query === asked) return;
    const timer = window.setTimeout(() => askRef.current(query), DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query, asked]);
  // Also what was selected in the page: to go on with, after going to a result.
  useEffect(() => {
    if (initialQuery !== undefined) lastQuery.set(content, initialQuery);
  }, [content, initialQuery]);
  // Typing replaces the old one.
  useEffect(() => inputRef.current?.select(), []);

  const { matches, total } = useMemo(() => searchBook(bookText(content), asked, limit), [content, asked, limit]);
  const count = total >= MOST_MATCHES ? `${MOST_MATCHES.toLocaleString()}+` : total.toLocaleString();
  return (
    <ReaderPanel
      title="Search"
      className="reader-search"
      onClose={onClose}
      head={
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            ask(query);
            // Makes room for the results on a phone: the keyboard goes.
            listRef.current?.focus({ preventScroll: true });
          }}
        >
          <div className="search-box">
            <i className="fas fa-magnifying-glass" aria-hidden="true"></i>
            <input
              ref={inputRef}
              data-first-focus
              type="search"
              className="form-control"
              placeholder="Search in the book"
              aria-label="Search in the book"
              autoComplete="off"
              enterKeyHint="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="small text-muted mt-2" role="status">
            {asked.trim() && (total ? `${count} ${total === 1 ? 'result' : 'results'}` : 'No results')}
          </div>
        </form>
      }
    >
      <ol className="reader-list" ref={listRef} tabIndex={-1} aria-label="Results">
        {matches.map((m, i) => (
          <li key={i}>
            <button type="button" className="reader-result" onClick={() => onGo(placeOf(content, m.sentence), { flash: m.sentence })}>
              <span>
                {m.before}
                <mark>{m.match}</mark>
                {m.after}
              </span>
              <Where content={content} sentence={m.sentence} />
            </button>
          </li>
        ))}
      </ol>
      {total > matches.length && (
        <button type="button" className="btn btn-secondary d-block mx-auto my-3" onClick={() => setLimit(limit + AT_ONCE)}>
          Show more
        </button>
      )}
    </ReaderPanel>
  );
}
