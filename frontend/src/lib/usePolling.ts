import { useCallback, useEffect, useRef } from 'react';

/**
 * Call `fetch` every `intervalMs` while `enabled` and hand each answer to
 * `apply`. One request at a time: a tick is skipped while the previous poll
 * is still out (a slow server under load), so answers can't arrive out of order.
 *
 * Returns `invalidate()`. Call it whenever the data is changed locally (a
 * cancel, retry or upload whose response is applied directly): any poll that
 * started before then is dropped when it lands, so its older snapshot can't
 * overwrite the newer result.
 *
 * `fetch` should be stable (useCallback); changing it restarts the polling.
 * Failures are logged only; the next tick tries again.
 */
export function usePolling<T>(
  enabled: boolean,
  intervalMs: number,
  fetch: () => Promise<T>,
  apply: (result: T) => void,
): () => void {
  const generation = useRef(0);
  const applyRef = useRef(apply);
  useEffect(() => {
    applyRef.current = apply;
  });

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let inFlight = false;
    const timer = window.setInterval(() => {
      if (inFlight) return;
      inFlight = true;
      const startedAt = generation.current;
      fetch()
        .then((result) => {
          if (!stopped && startedAt === generation.current) applyRef.current(result);
        })
        .catch((err: unknown) => console.error('Error polling status:', err))
        .finally(() => {
          inFlight = false;
        });
    }, intervalMs);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [enabled, intervalMs, fetch]);

  return useCallback(() => {
    generation.current++;
  }, []);
}
