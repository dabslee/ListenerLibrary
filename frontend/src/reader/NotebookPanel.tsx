// The highlights, notes and bookmarks: to go to, change, delete and save as a file.

import { useMemo, useRef, useState } from 'react';
import type { EbookContent } from '../api/types';
import { EmptyState } from '../components/PageParts';
import { useToast } from '../components/Toasts';
import type { ReaderMark } from './audioMarks';
import { formatTime } from '../lib/format';
import { describePlace, placeOf } from './bookText';
import NoteForm, { COLORS } from './NoteForm';
import { notesAsText, type BookNotes } from './notes';
import ReaderPanel from './ReaderPanel';
import { Where } from './SearchPanel';
import type { GoTo } from './types';

const FILTERS = [
  { value: 'all', label: 'All', none: 'Nothing marked yet', has: () => true },
  { value: 'highlights', label: 'Highlights', none: 'No highlights yet', has: (a: ReaderMark) => a.kind === 'highlight' },
  { value: 'notes', label: 'Notes', none: 'No notes yet', has: (a: ReaderMark) => !!a.note && !a.audio },
  { value: 'bookmarks', label: 'Bookmarks', none: 'No bookmarks yet', has: (a: ReaderMark) => a.kind === 'bookmark' },
] as const;

/** Download the notes; on a phone, share them, which is how a file is saved there. */
async function saveAsFile(name: string, text: string): Promise<void> {
  const file = new File([text], name, { type: 'text/markdown' });
  if (window.matchMedia?.('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try {
      return await navigator.share({ files: [file] });
    } catch (err) {
      if ((err as DOMException).name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // Not at once: Safari may still have to read it.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** What the notebook shows and changes. */
export interface Notebook extends Pick<BookNotes, 'change' | 'remove'> {
  annotations: readonly ReaderMark[];
}

export const deleteQuestion = ({ kind, note, audio }: ReaderMark) =>
  audio ? `Delete the bookmark "${audio.name}"?` : kind === 'bookmark' ? (note ? 'Delete this bookmark and its note?' : 'Delete this bookmark?') : note ? 'Delete this highlight and its note?' : 'Delete this highlight?';

function Entry({
  annotation,
  content,
  notes,
  editing,
  onEdit,
  onGo,
  onDelete,
}: {
  annotation: ReaderMark;
  content: EbookContent;
  notes: Notebook;
  editing: boolean;
  onEdit: (on: boolean) => void;
  onGo: () => void;
  onDelete: () => void;
}) {
  const { id, kind, color, note, text, start, audio } = annotation;
  const editRef = useRef<HTMLButtonElement>(null);
  const isHighlight = kind === 'highlight';
  const doneEditing = () => {
    onEdit(false);
    window.requestAnimationFrame(() => editRef.current?.focus());
  };
  return (
    <li className="notebook-entry" data-color={isHighlight ? color : undefined}>
      <button type="button" className="notebook-text" title="Go to this place" onClick={onGo}>
        <span className="notebook-quote">
          {!isHighlight && <i className={`fas ${audio ? 'fa-headphones' : 'fa-bookmark'}`} aria-hidden="true"></i>}
          <span>{text || 'Bookmark'}</span>
        </span>
        <Where content={content} sentence={start[0]} />
      </button>
      {editing ? (
        <NoteForm
          note={note}
          onSave={(value) => notes.change(id, { note: value })}
          onDone={doneEditing}
          onCancel={doneEditing}
        />
      ) : (
        <>
          {note && <p className="notebook-note">{note}</p>}
          <div className="notebook-tools">
            {isHighlight && (
              <div className="note-colors" role="group" aria-label="Color">
                {COLORS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    className="note-color"
                    data-color={c.value}
                    title={c.label}
                    aria-label={c.label}
                    aria-pressed={c.value === color}
                    onClick={() => notes.change(id, { color: c.value })}
                  >
                    {c.value === color && <i className="fas fa-check" aria-hidden="true"></i>}
                  </button>
                ))}
              </div>
            )}
            {audio ? (
              <span className="notebook-audio">
                From the player, at <span className="tabular">{formatTime(audio.position)}</span>
              </span>
            ) : (
              <button ref={editRef} type="button" className="icon-btn ms-auto" title={note ? 'Edit note' : 'Add note'} aria-label={note ? 'Edit note' : 'Add note'} onClick={() => onEdit(true)}>
                <i className="fas fa-pen" aria-hidden="true"></i>
              </button>
            )}
            <button type="button" className="icon-btn" title="Delete" aria-label="Delete" onClick={onDelete}>
              <i className="fas fa-trash" aria-hidden="true"></i>
            </button>
          </div>
        </>
      )}
    </li>
  );
}

export function NotebookPanel({ content, notes, onGo, onClose }: { content: EbookContent; notes: Notebook; onGo: GoTo; onClose: () => void }) {
  const toast = useToast();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['value']>('all');
  const [editing, setEditing] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const { annotations } = notes;
  const { none, has } = FILTERS.find((f) => f.value === filter)!;
  const shown = useMemo(() => annotations.filter(has), [annotations, has]);

  const save = () => {
    const title = content.title || 'Book';
    const text = notesAsText(title, content.author ?? '', annotations, (sentence) => describePlace(content, sentence));
    // Characters no file name may have.
    const name = title.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').trim().slice(0, 80);
    saveAsFile(`${name} - notes.md`, text).catch((err: unknown) => {
      console.error('Failed to save the notes', err);
      toast("Couldn't save the file.", 'error');
    });
  };
  const remove = (annotation: ReaderMark) => {
    if (!window.confirm(deleteQuestion(annotation))) return;
    notes.remove(annotation.id);
    // The list goes with its last entry.
    const list = listRef.current;
    (shown.length > 1 ? list : list?.closest<HTMLElement>('.reader-panel'))?.focus({ preventScroll: true });
  };

  return (
    <ReaderPanel
      title="Notebook"
      onClose={onClose}
      tools={
        annotations.length > 0 && (
          <button type="button" className="icon-btn" title="Save as file" aria-label="Save as file" onClick={save}>
            <i className="fas fa-file-arrow-down" aria-hidden="true"></i>
          </button>
        )
      }
      head={
        annotations.length > 0 && (
          <div className="notebook-filters" role="group" aria-label="Show">
            {FILTERS.map((f) => (
              <button key={f.value} type="button" className="chip" aria-pressed={f.value === filter} onClick={() => setFilter(f.value)}>
                {f.label}
              </button>
            ))}
          </div>
        )
      }
    >
      {shown.length > 0 ? (
        <ul className="reader-list" ref={listRef} tabIndex={-1} aria-label="Notebook">
          {shown.map((a) => (
            <Entry
              key={a.id}
              annotation={a}
              content={content}
              notes={notes}
              editing={editing === a.id}
              onEdit={(on) => setEditing(on ? a.id : null)}
              onGo={() => onGo(placeOf(content, a.start[0]), { flash: a.start[0] })}
              onDelete={() => remove(a)}
            />
          ))}
        </ul>
      ) : (
        <EmptyState icon={filter === 'bookmarks' ? 'fa-bookmark' : 'fa-highlighter'} title={none} />
      )}
    </ReaderPanel>
  );
}
