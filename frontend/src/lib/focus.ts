/**
 * After a dialog closed: when the button that opened it is gone (it was in a
 * menu that closed too), the focus is on nothing. Put it on `selector`.
 */
export function focusIfLost(selector: string): void {
  // A moment later: a closing dialog still holds on to the focus.
  window.requestAnimationFrame(() => {
    const { activeElement } = document;
    if (activeElement && activeElement !== document.body) return;
    document.querySelector<HTMLElement>(selector)?.focus();
  });
}

/** 'smooth', unless the user asked for less motion. */
export function scrollBehavior(): ScrollBehavior {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}
