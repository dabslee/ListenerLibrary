// The sidebar's right edge, dragged to make it wider or narrower.

import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { DEFAULT_LOOK, paintSidebar, setLook, SIDEBAR_RANGE, useLook } from '../../lib/look';

const [MIN, MAX] = SIDEBAR_RANGE;
const STEP = 16;

/** The widest the window has room for; style.css has the same limit. */
const room = () => Math.min(MAX, Math.floor(window.innerWidth / 3));
const clamp = (width: number) => Math.round(Math.max(MIN, Math.min(width, room())));

export default function SidebarResizer() {
  const { sidebar } = useLook();
  /** While dragging: from the pointer to the edge, and the width so far. */
  const drag = useRef<{ offset: number; width: number } | null>(null);
  const shown = clamp(sidebar);

  const end = (keep: boolean) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    // A click isn't a change, even in a window too small for the saved width.
    if (keep && d.width !== shown) setLook({ sidebar: d.width });
    else paintSidebar(sidebar);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const width = { ArrowLeft: shown - STEP, ArrowRight: shown + STEP, Home: MIN, End: MAX }[e.key];
    if (width === undefined) return;
    e.preventDefault();
    setLook({ sidebar: clamp(width) });
  };

  return (
    <div
      className="sidebar-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="Sidebar width"
      aria-valuemin={MIN}
      aria-valuemax={MAX}
      aria-valuenow={shown}
      tabIndex={0}
      // Or the browser would drag the link that comes to lie under the pointer.
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e: PointerEvent<HTMLElement>) => {
        if (e.button !== 0) return;
        drag.current = { offset: shown - e.clientX, width: shown };
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        drag.current.width = clamp(e.clientX + drag.current.offset);
        paintSidebar(drag.current.width);
      }}
      onPointerUp={() => end(true)}
      onPointerCancel={() => end(false)}
      onDoubleClick={() => setLook({ sidebar: DEFAULT_LOOK.sidebar })}
      onKeyDown={onKeyDown}
    ></div>
  );
}
