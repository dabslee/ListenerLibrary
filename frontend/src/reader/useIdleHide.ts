// While the audio plays, the header and the controls leave the page to the
// text again when nobody has used them for a while.

import { useEffect, useRef, type RefObject } from 'react';

export const IDLE_MS = 4000;

const BARS = '.reader-header, .reader-controls';
const EVENTS = ['pointerdown', 'pointermove', 'keydown', 'input', 'change', 'focusin', 'focusout'] as const;
/** The last one with no button down: what opens on top (a list, a menu) can keep the release to itself. */
const RELEASES = ['pointerup', 'pointercancel', 'pointermove'] as const;
const CHOOSING_WAITS = 7;

/** `isOn` while they are shown and may go; `hide` is called then. */
export function useIdleHide(mainRef: RefObject<HTMLElement | null>, isOn: boolean, hide: () => void): void {
  const latest = useRef(hide);
  useEffect(() => {
    latest.current = hide;
  });
  useEffect(() => {
    const main = mainRef.current;
    if (!main || !isOn) return;
    let timer: ReturnType<typeof setTimeout>;
    /** A finger or the button of the mouse is down on them. */
    let isPressed = false;
    /**
     * The list of speeds may be open. Nothing says when it is closed without
     * picking another, so this is for how many more times to wait.
     */
    let choosing = 0;
    const isUsed = () =>
      isPressed ||
      choosing-- > 0 ||
      // Someone gets around with the keyboard.
      [...main.querySelectorAll(BARS)].some((bar) => bar.querySelector(':focus-visible')) ||
      // The focus returns to the button that opened it.
      !!document.querySelector('.modal.show, .offcanvas.show');
    const wait = () => {
      clearTimeout(timer);
      timer = setTimeout(() => (isUsed() ? wait() : latest.current()), IDLE_MS);
    };
    const onUse = (e: Event) => {
      const target = e.target as Element;
      if (!target.closest(BARS)) return;
      if (e.type === 'pointerdown') {
        isPressed = true;
        choosing = target.matches('select') ? CHOOSING_WAITS : 0;
      } else if (e.type === 'change' || e.type === 'focusout') choosing = 0;
      wait();
    };
    const onRelease = (e: PointerEvent) => {
      if (!isPressed || (e.type === 'pointermove' && e.buttons)) return;
      isPressed = false;
      wait();
    };
    wait();
    EVENTS.forEach((type) => main.addEventListener(type, onUse));
    RELEASES.forEach((type) => window.addEventListener(type, onRelease));
    return () => {
      clearTimeout(timer);
      EVENTS.forEach((type) => main.removeEventListener(type, onUse));
      RELEASES.forEach((type) => window.removeEventListener(type, onRelease));
    };
  }, [mainRef, isOn]);
}
