// The table of contents, with going to a location or percentage.

import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import type { EbookContent } from '../api/types';
import { bookText, chapterAt, chaptersOf, fractionOf, locationCount, locationOf, placeOf, sentenceAtFraction, sentenceAtLocation, type BookText } from './bookText';
import ReaderPanel from './ReaderPanel';
import type { GoTo, Place } from './types';

/** The sentence that "45%", "120" or "Location 1,200" means; null when there is no such place. */
export function sentenceFor(text: BookText, typed: string): number | null {
  const value = typed.trim();
  const percent = value.match(/^(\d+(?:[.,]\d+)?)\s*%$/);
  if (percent) {
    const number = Number(percent[1].replace(',', '.'));
    return number <= 100 ? sentenceAtFraction(text, number / 100) : null;
  }
  const digits = value.replace(/^loc(?:ation)?\.?\s*/i, '');
  if (!/^(?:\d+|\d{1,3}(?:[,.\s]\d{3})+)$/.test(digits)) return null;
  const location = Number(digits.replace(/\D/g, ''));
  return location >= 1 && location <= locationCount(text) ? sentenceAtLocation(text, location) : null;
}

function GoToForm({ text, place, onGo }: { text: BookText; place: Place; onGo: (sentence: number) => void }) {
  const id = useId();
  const [typed, setTyped] = useState('');
  const [wrong, setWrong] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const last = locationCount(text).toLocaleString();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const sentence = sentenceFor(text, typed);
    if (sentence !== null) return onGo(sentence);
    setWrong(true);
    inputRef.current?.focus();
  };
  return (
    <form onSubmit={submit}>
      <div className="d-flex align-items-baseline justify-content-between gap-2 mb-1">
        <label htmlFor={id}>Go to</label>
        <span className="small text-muted tabular">
          Location {locationOf(text, place.sentence).toLocaleString()} of {last}
        </span>
      </div>
      <div className="d-flex gap-2">
        <input
          ref={inputRef}
          id={id}
          type="text"
          className={`form-control${wrong ? ' is-invalid' : ''}`}
          placeholder="45% or a location"
          autoComplete="off"
          enterKeyHint="go"
          aria-invalid={wrong}
          aria-describedby={wrong ? `${id}-error` : undefined}
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            setWrong(false);
          }}
        />
        <button type="submit" className="btn btn-secondary flex-shrink-0">
          Go
        </button>
      </div>
      {wrong && (
        <div id={`${id}-error`} className="small text-danger mt-1" role="alert">
          Enter a percentage up to 100%, or a location from 1 to {last}.
        </div>
      )}
    </form>
  );
}

export function ContentsPanel({ content, place, onGo, onClose }: { content: EbookContent; place: Place; onGo: GoTo; onClose: () => void }) {
  const text = bookText(content);
  const chapters = chaptersOf(content);
  const current = chapterAt(chapters, place);
  const bodyRef = useRef<HTMLDivElement>(null);
  const percents = useMemo(() => chapters.map((c) => `${Math.round(fractionOf(text, c.sentence) * 100)}%`), [chapters, text]);

  // Only as it opens. Not with scrollIntoView, which would scroll the reader, too.
  useLayoutEffect(() => {
    const body = bodyRef.current;
    const line = body?.querySelector<HTMLElement>('[aria-current]');
    if (body && line) body.scrollTop += line.getBoundingClientRect().top - body.getBoundingClientRect().top - (body.clientHeight - line.offsetHeight) / 2;
  }, []);

  return (
    <ReaderPanel
      title="Contents"
      onClose={onClose}
      bodyRef={bodyRef}
      head={<GoToForm text={text} place={place} onGo={(sentence) => onGo(placeOf(content, sentence))} />}
    >
      <ol className="reader-list">
        {chapters.map((chapter, i) => (
          <li key={i}>
            <button
              type="button"
              className="reader-chapter"
              style={{ '--level': Math.min(chapter.level, 5) } as CSSProperties}
              aria-current={i === current ? 'true' : undefined}
              onClick={() => onGo({ document: chapter.document, sentence: chapter.sentence })}
            >
              <span>{chapter.title}</span>
              <span className="tabular">{percents[i]}</span>
            </button>
          </li>
        ))}
      </ol>
      {!chapters.length && <p className="text-muted">No chapters</p>}
    </ReaderPanel>
  );
}
