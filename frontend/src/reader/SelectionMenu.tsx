// Shown at a selection, or at a highlight that was tapped.

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import type { EbookAnnotation, HighlightColor } from '../api/types';
import { useToast } from '../components/Toasts';
import NoteForm, { COLORS } from './NoteForm';
import { deleteQuestion } from './NotebookPanel';
import { OWN_KEYS } from './ReaderPanel';
import type { TextSelection } from './types';

/** Clear of the handles at the ends of a selection, on a touch screen. */
const GAP = 14;
const MARGIN = 8;
/** More isn't a word or a name to look up. */
const MOST_WORDS = 4;

const wordsIn = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

/** What can be seen: less than the window when a keyboard is open. */
function visibleArea() {
  const view = window.visualViewport;
  const top = view?.offsetTop ?? 0;
  const left = view?.offsetLeft ?? 0;
  return { top, left, bottom: top + (view?.height ?? window.innerHeight), right: left + (view?.width ?? window.innerWidth) };
}

/** Where a box of this size goes: under the selection, else above it, else over it, and always in `area`. */
export function menuPlace(
  rect: TextSelection['rect'],
  { width, height }: { width: number; height: number },
  area: { top: number; bottom: number; left: number; right: number },
): { left: number; top: number } {
  const below = rect.bottom + GAP;
  const above = rect.top - GAP - height;
  const lowest = area.bottom - MARGIN - height;
  const top = below <= lowest ? below : above >= area.top + MARGIN ? above : lowest;
  const middle = (rect.left + rect.right) / 2 - width / 2;
  return {
    left: Math.max(area.left + MARGIN, Math.min(middle, area.right - MARGIN - width)),
    top: Math.max(area.top + MARGIN, top),
  };
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Not over plain http, or not allowed.
    const field = document.createElement('textarea');
    field.value = text;
    field.readOnly = true; // no keyboard
    field.style.cssText = 'position:fixed;top:0;opacity:0';
    document.body.append(field);
    field.select();
    const copied = document.execCommand('copy');
    field.remove();
    if (!copied) throw new Error('Copying is not possible');
  }
}

/** Whether what has the focus shows it, so the keyboard is in use. */
function byKeyboard(): boolean {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return !!el && el !== document.body && el.matches(':focus-visible');
}

export function SelectionMenu({
  selection,
  annotation,
  onClose,
  onPlay,
  onHighlight,
  onNote,
  onRemove,
  onLookup,
  onSearch,
}: {
  onClose: () => void;
  selection: TextSelection;
  annotation: EbookAnnotation | null;
  /** Missing when the audio doesn't have this sentence. */
  onPlay?: () => void;
  onHighlight: (color: HighlightColor) => void;
  /** Also when the menu closes while one is being written. */
  onNote: (note: string) => void;
  /** Delete `annotation`. */
  onRemove: () => void;
  onLookup: (text: string) => void;
  onSearch: (text: string) => void;
}) {
  const toast = useToast();
  const ref = useRef<HTMLDivElement>(null);
  const [writing, setWriting] = useState(false);
  const { rect, text } = selection;
  const { top, bottom, left, right } = rect;

  useLayoutEffect(() => {
    const menu = ref.current!;
    const place = () => {
      // Measured from where it would be at 0, 0: `fixed` counts from the
      // sheet instead of the screen while that moves.
      menu.style.left = menu.style.top = '0';
      const at = menu.getBoundingClientRect();
      const to = menuPlace({ top, bottom, left, right }, at, visibleArea());
      menu.style.left = `${to.left - at.left}px`;
      menu.style.top = `${to.top - at.top}px`;
    };
    place();
    const view = window.visualViewport;
    window.addEventListener('resize', place);
    view?.addEventListener('resize', place);
    view?.addEventListener('scroll', place);
    return () => {
      window.removeEventListener('resize', place);
      view?.removeEventListener('resize', place);
      view?.removeEventListener('scroll', place);
    };
  }, [top, bottom, left, right, writing]);

  // The focus stays where it is, or the selection could go; but someone who
  // got here with the keyboard has to get into the menu.
  useLayoutEffect(() => {
    const menu = ref.current!;
    if (selection.byPointer || !byKeyboard()) return;
    const opener = document.activeElement as HTMLElement;
    menu.querySelector('button')?.focus({ preventScroll: true });
    return () => {
      if (menu.contains(document.activeElement)) opener.focus({ preventScroll: true });
    };
  }, []);

  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);
  // From anywhere, as the focus isn't in the menu. The note has its own.
  useEffect(() => {
    if (writing) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      closeRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [writing]);

  // One stop for Tab; the arrow keys go through the buttons (onArrow).
  const [stop, setStop] = useState(0);
  useLayoutEffect(() => {
    ref.current!.querySelectorAll<HTMLButtonElement>('[role=toolbar] button').forEach((button, i) => (button.tabIndex = i === stop ? 0 : -1));
  });
  const onArrow = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.shiftKey) return; // changes what is selected
    const buttons = [...e.currentTarget.querySelectorAll('button')];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowLeft: at - 1, ArrowUp: at - 1, ArrowRight: at + 1, ArrowDown: at + 1, Home: 0, End: buttons.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = (to + buttons.length) % buttons.length;
    setStop(next);
    buttons[next].focus();
  };
  /** Pressing a button would clear the selection. */
  const keepSelection = (e: PointerEvent | MouseEvent) => {
    if (!(e.target as Element).closest('textarea')) e.preventDefault();
  };

  const act = (action: () => void) => () => {
    action();
    onClose();
  };
  const copy = async () => {
    try {
      await copyText(text);
      toast('Copied', 'success');
    } catch {
      toast("Couldn't copy the text.", 'error');
    }
    onClose();
  };
  const share = async () => {
    try {
      await navigator.share({ text });
    } catch (err) {
      if ((err as DOMException).name !== 'AbortError') toast("Couldn't share the text.", 'error');
    }
    onClose();
  };
  const remove = () => {
    // A note is gone for good; a highlight is made again in a moment.
    if (annotation?.note && !window.confirm(deleteQuestion(annotation))) return;
    act(onRemove)();
  };

  const stopWriting = () => {
    flushSync(() => setWriting(false));
    // The field that had the focus is gone.
    ref.current?.querySelector('button')?.focus({ preventScroll: true });
  };

  const tool = (icon: string, label: string, onClick: () => void) => (
    <button type="button" className="selection-tool" onClick={onClick}>
      <i className={`fas ${icon}`} aria-hidden="true"></i>
      {label}
    </button>
  );
  return (
    <div
      className="selection-menu"
      ref={ref}
      data-keeps-drag
      onPointerDown={keepSelection}
      onMouseDown={keepSelection}
      onClick={(e) => e.stopPropagation()}
      // They would turn the page or skip in the audio.
      onKeyDown={(e) => OWN_KEYS.includes(e.key) && e.stopPropagation()}
    >
      {writing ? (
        <NoteForm note={annotation?.note ?? ''} onSave={onNote} onDone={onClose} onCancel={stopWriting} />
      ) : (
        <div role="toolbar" aria-label={annotation ? 'Highlight' : 'Selection'} onKeyDown={onArrow}>
          <div className="note-colors">
            {COLORS.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                className="note-color"
                data-color={value}
                title={`Highlight in ${label.toLowerCase()}`}
                aria-label={`Highlight in ${label.toLowerCase()}`}
                aria-pressed={annotation?.color === value}
                onClick={act(() => onHighlight(value))}
              >
                {annotation?.color === value && <i className="fas fa-check" aria-hidden="true"></i>}
              </button>
            ))}
          </div>
          <div className="selection-tools">
            {tool('fa-pen', 'Note', () => setWriting(true))}
            {wordsIn(text) > 0 && wordsIn(text) <= MOST_WORDS && tool('fa-book', 'Look up', act(() => onLookup(text)))}
            {tool('fa-magnifying-glass', 'Search', act(() => onSearch(text)))}
            {onPlay && tool('fa-play', 'Play', act(onPlay))}
            {tool('fa-copy', 'Copy', () => void copy())}
            {typeof navigator.share === 'function' && tool('fa-share-nodes', 'Share', () => void share())}
            {annotation && tool('fa-trash', 'Delete', remove)}
          </div>
        </div>
      )}
    </div>
  );
}
