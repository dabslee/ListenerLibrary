import { useCallback, useSyncExternalStore } from 'react';

/** Whether a CSS media query matches, live. False where matchMedia is missing (tests). */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (fn: () => void) => {
      const mql = window.matchMedia?.(query);
      mql?.addEventListener('change', fn);
      return () => mql?.removeEventListener('change', fn);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia?.(query).matches ?? false,
    () => false,
  );
}
