// A line of the player. When it is too long it scrolls to its end and back,
// and rests under the mouse; for who wants less motion it ends in "…".

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

/** What fades out at the right (style.css), which the end of the text goes past. */
const FADE = 16;
const PIXELS_PER_SECOND = 30;
/** At its start and at its end. */
const REST_SECONDS = 2.5;

function scrolling(by: number): CSSProperties {
  const seconds = 2 * (REST_SECONDS + by / PIXELS_PER_SECOND);
  const rest = (REST_SECONDS / seconds) * 100;
  const pace = `linear(0 0%, 0 ${rest.toFixed(1)}%, 1 50%, 1 ${(50 + rest).toFixed(1)}%, 0 100%)`;
  return { '--by': `${-by}px`, '--time': `${seconds.toFixed(1)}s`, '--pace': pace } as CSSProperties;
}

/** Give it a `key` that changes with the text, to begin again at the start. */
export default function ScrollingLine({ id, className = '', children }: { id?: string; className?: string; children: ReactNode }) {
  const lineRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const [by, setBy] = useState(0);
  const measure = useCallback(() => {
    if (!lineRef.current || !textRef.current) return;
    const over = textRef.current.offsetWidth - lineRef.current.clientWidth;
    setBy(over > 1 ? over + FADE : 0);
  }, []);
  // After every render: the text may be another one.
  useLayoutEffect(measure);
  useEffect(() => {
    void document.fonts?.ready.then(measure);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(lineRef.current!);
    return () => observer.disconnect();
  }, [measure]);

  return (
    <div
      ref={lineRef}
      id={id}
      className={`scrolling-line${by ? ' scrolls' : ''}${className && ` ${className}`}`}
      style={by ? scrolling(by) : undefined}
    >
      <span ref={textRef}>{children}</span>
    </div>
  );
}
