import type { RefObject } from 'react';
import FieldErrors from '../FieldErrors';

/** The optional EPUB of a playlist form (`ebook`), with what the playlist has now. */
export default function EbookField({
  inputRef,
  file,
  hasBook = false,
  remove = false,
  onRemove,
  onPick,
  errors,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  file: File | null;
  hasBook?: boolean;
  remove?: boolean;
  onRemove?: (remove: boolean) => void;
  onPick: (file: File | null) => void;
  errors?: string[];
}) {
  return (
    <div className="mb-3">
      <label htmlFor="id_ebook" className="form-label">
        {hasBook ? 'Replace the EPUB (optional)' : 'EPUB (optional)'}
      </label>
      <div className="d-flex gap-2">
        <input
          ref={inputRef}
          type="file"
          id="id_ebook"
          accept=".epub,application/epub+zip"
          className={`form-control${errors?.length ? ' is-invalid' : ''}`}
          aria-invalid={errors?.length ? true : undefined}
          aria-describedby={errors?.length ? 'id_ebook-errors ebook-help' : 'ebook-help'}
          disabled={remove}
          onChange={(e) => onPick(e.target.files?.[0] ?? null)}
        />
        {file && (
          <button
            type="button"
            className="btn btn-secondary flex-shrink-0"
            onClick={() => {
              if (inputRef.current) inputRef.current.value = '';
              onPick(null);
              inputRef.current?.focus();
            }}
          >
            Don't use it
          </button>
        )}
      </div>
      <small id="ebook-help" className="form-text text-muted">
        The book of an audiobook, to read along in the player. Tracks without a transcript are transcribed to line it up.
      </small>
      <FieldErrors id="id_ebook" messages={errors} />
      {hasBook && (
        <div className="form-check mt-2">
          <input
            type="checkbox"
            id="id_remove_ebook"
            className="form-check-input"
            checked={remove}
            onChange={(e) => onRemove?.(e.target.checked)}
          />
          <label htmlFor="id_remove_ebook" className="form-check-label">
            Remove the book this playlist has
          </label>
        </div>
      )}
    </div>
  );
}
