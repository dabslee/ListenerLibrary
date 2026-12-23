import { useLayoutEffect, useRef, type FormEvent, type KeyboardEvent } from 'react';
import type { HighlightColor } from '../api/types';
import { MAX_NOTE_CHARS } from './notes';

export const COLORS: ReadonlyArray<{ value: HighlightColor; label: string }> = [
  { value: 'yellow', label: 'Yellow' },
  { value: 'blue', label: 'Blue' },
  { value: 'pink', label: 'Pink' },
  { value: 'orange', label: 'Orange' },
];

/**
 * Where the note at a highlight is written. What was written is also saved when
 * the form goes away otherwise: with a tap on the page, say.
 */
export default function NoteForm({
  note,
  onSave,
  onDone,
  onCancel,
}: {
  note: string;
  onSave: (note: string) => void;
  /** After saving with the button. */
  onDone: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const isEnded = useRef(false);
  const saveRef = useRef(onSave);
  useLayoutEffect(() => {
    saveRef.current = onSave;
  });
  useLayoutEffect(() => {
    const field = ref.current!;
    return () => {
      const text = field.value.trim();
      if (!isEnded.current && text && text !== note) saveRef.current(text);
    };
  }, []);
  // While the tap that opened it counts, or an iPhone shows no keyboard.
  useLayoutEffect(() => {
    const field = ref.current!;
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
    // In the notebook, above the keyboard.
    const body = field.closest('.reader-panel-body');
    const form = field.form!;
    const show = () => {
      if (!body) return;
      const { top, bottom } = body.getBoundingClientRect();
      const at = form.getBoundingClientRect();
      if (at.bottom > bottom) body.scrollTop += Math.min(at.bottom - bottom, at.top - top);
      else if (at.top < top) body.scrollTop -= top - at.top;
    };
    show();
    const view = window.visualViewport;
    view?.addEventListener('resize', show);
    return () => view?.removeEventListener('resize', show);
  }, []);
  const save = (e: FormEvent | KeyboardEvent) => {
    e.preventDefault();
    isEnded.current = true;
    onSave(ref.current!.value.trim());
    onDone();
  };
  const cancel = () => {
    isEnded.current = true;
    onCancel();
  };
  return (
    <form
      className="note-form"
      onSubmit={save}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save(e);
        if (e.key !== 'Escape') return;
        e.stopPropagation(); // only this closes
        cancel();
      }}
    >
      <textarea ref={ref} className="form-control" rows={3} aria-label="Note" placeholder="Note" maxLength={MAX_NOTE_CHARS} defaultValue={note} />
      <div className="d-flex justify-content-end gap-2 mt-2">
        <button type="button" className="btn btn-sm btn-outline-secondary" onClick={cancel}>
          Cancel
        </button>
        <button type="submit" className="btn btn-sm btn-primary">
          Done
        </button>
      </div>
    </form>
  );
}
