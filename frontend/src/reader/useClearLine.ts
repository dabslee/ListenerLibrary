// The header and the controls lie over the page, which stays as it is under
// them. Only where the slider is dragged to a sentence they hide does it move
// out from under them, and back once they are gone.

import { useLayoutEffect, type RefObject } from 'react';
import { shiftFor } from './pageMath';
import type { Surface } from './pageTypes';

const ROOM_PX = 6;
/** Below the header, for the button that leads back (styles/reader.css): it comes when the slider is let go. */
const OFFER_PX = 64;

/** `line` is the sentence, or -1 when nothing has to be seen; `isHeld` leaves the page where it is. */
export function useClearLine(mainRef: RefObject<HTMLElement | null>, surface: RefObject<Surface | null>, line: number, isHeld: boolean): void {
  // After every render: the controls get higher when buttons come into them.
  useLayoutEffect(() => {
    const main = mainRef.current;
    const area = main?.querySelector<HTMLElement>('.reader-area');
    if (!main || !area || isHeld) return;
    const extent = line < 0 ? null : (surface.current?.extent(line) ?? null);
    let shift = 0;
    if (extent) {
      const header = main.querySelector<HTMLElement>('.reader-header')!;
      const controls = main.querySelector<HTMLElement>('.reader-controls')!;
      const clear = {
        top: header.offsetHeight + ROOM_PX - area.offsetTop,
        bottom: controls.offsetTop - ROOM_PX - area.offsetTop,
      };
      // Unless there is no room for both, as on a phone on its side.
      if (extent.bottom - extent.top <= clear.bottom - clear.top - OFFER_PX) clear.top += OFFER_PX;
      shift = shiftFor(extent, clear, Number(area.dataset.shift ?? 0));
    }
    area.dataset.shift = String(shift);
    area.style.transform = shift ? `translateY(${shift}px)` : '';
  });
}
