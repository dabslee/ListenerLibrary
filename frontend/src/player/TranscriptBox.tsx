// The transcript box of the full-screen player: search on top, and below it
// text that scrolls along with playback until the listener scrolls away.

import type { ReactNode, RefObject } from 'react';
import type { useFollow } from '../lib/useFollow';

const SCROLL_KEYS = ['Tab', 'PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown'];

export default function TranscriptBox({
  query,
  onQuery,
  onNext,
  status,
  contentRef,
  follow,
  isCurrent,
  children,
}: {
  query: string;
  onQuery: (value: string) => void;
  /** Enter in the search box. */
  onNext?: () => void;
  /** What the search found. */
  status: string | null;
  contentRef: RefObject<HTMLDivElement | null>;
  follow: ReturnType<typeof useFollow>;
  /** Whether this element is the line being read. */
  isCurrent: (el: HTMLElement) => boolean;
  children: ReactNode;
}) {
  const { following, setFollowing, handlers, onScroll } = follow;
  return (
    <div className="focus-panel-body" id="transcript-container">
      <div className="px-3 pt-3">
        <input
          type="search"
          id="transcript-search"
          className="form-control form-control-sm"
          placeholder="Search transcript"
          aria-label="Search transcript"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && onNext?.()}
        />
      </div>
      {status && (
        <div className="text-muted small px-3 pt-2" role="status">
          {status}
        </div>
      )}
      <div
        id="transcript-content"
        ref={contentRef}
        className="transcript-scroll"
        {...handlers}
        onScroll={onScroll}
        // Moving through the lines with the keyboard, too.
        onKeyDown={(e) => SCROLL_KEYS.includes(e.key) && setFollowing(false)}
        onFocus={(e) => {
          // The element itself, also when it is in the shadow root of a book's page.
          const el = e.nativeEvent.composedPath()[0] as HTMLElement;
          if (el.matches(':focus-visible') && !isCurrent(el)) setFollowing(false);
        }}
      >
        {children}
      </div>
      {!following && (
        <button type="button" id="scroll-to-current-btn" className="btn btn-sm btn-primary" onClick={() => setFollowing(true)}>
          Jump to current line
        </button>
      )}
    </div>
  );
}
