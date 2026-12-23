// The frame of what opens next to the page in the e-reader: a sheet at the
// side of a wide screen, or at the bottom of a phone's. It is drawn in the
// reader rather than in <body>, so that it has the reader's colors.

import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react';

/** Turn pages or skip in the audio elsewhere, and do something else in a panel. */
export const OWN_KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'];

/** Sets --keyboard on `ref` to how much of the screen an on-screen keyboard covers: Safari lays the page out as if it weren't there. */
export function useKeyboardInset(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const update = () => {
      const covered = window.innerHeight - view.height * view.scale - view.offsetTop;
      ref.current?.style.setProperty('--keyboard', `${covered > 80 ? Math.round(covered) : 0}px`);
    };
    update();
    view.addEventListener('resize', update);
    view.addEventListener('scroll', update);
    return () => {
      view.removeEventListener('resize', update);
      view.removeEventListener('scroll', update);
    };
  }, [ref]);
}

export default function ReaderPanel({
  title,
  onClose,
  className = '',
  tools,
  head,
  bodyRef,
  children,
}: {
  title: string;
  onClose: () => void;
  className?: string;
  /** Buttons next to the title. */
  tools?: ReactNode;
  /** Stays above what scrolls. */
  head?: ReactNode;
  bodyRef?: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  const panelRef = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);
  useKeyboardInset(panelRef);

  // Before the browser draws, and while the tap that opened it counts: else
  // an iPhone shows no keyboard for a field that gets the focus.
  useLayoutEffect(() => {
    const panel = panelRef.current!;
    const opener = document.activeElement as HTMLElement | null;
    (panel.querySelector<HTMLElement>('[data-first-focus]') ?? panel).focus({ preventScroll: true });
    return () => {
      const { activeElement } = document;
      if (!activeElement || activeElement === document.body || panel.contains(activeElement)) opener?.focus?.({ preventScroll: true });
    };
  }, []);

  // The focus can be on nothing: what had it is gone (a deleted note).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || (e.target !== document.body && e.target !== document.documentElement)) return;
      e.stopPropagation();
      closeRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
    } else if (OWN_KEYS.includes(e.key)) {
      e.stopPropagation();
    }
  };

  return (
    <section
      className={`reader-panel ${className}`}
      ref={panelRef}
      role="dialog"
      aria-label={title}
      tabIndex={-1}
      data-keeps-drag
      onClick={(e) => e.stopPropagation()}
      onKeyDown={onKeyDown}
    >
      <header className="reader-panel-head">
        <h2>{title}</h2>
        {tools}
        <button type="button" className="icon-btn" title="Close" aria-label="Close" onClick={onClose}>
          <i className="fas fa-xmark" aria-hidden="true"></i>
        </button>
      </header>
      {head && <div className="reader-panel-top">{head}</div>}
      <div className="reader-panel-body" ref={bodyRef}>
        {children}
      </div>
    </section>
  );
}
