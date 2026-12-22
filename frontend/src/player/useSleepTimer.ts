// Sleep timer: pauses playback after N minutes. Persisted in localStorage
// under the old player's keys, so a running (or paused) timer survives
// reloads and carries over from the template frontend.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ToastKind } from '../components/Toasts';
import type { SleepTimerApi, SleepTimerState } from './context';

const END_KEY = 'sleepTimerEndTime';
const PAUSED_KEY = 'isSleepTimerPaused';
const REMAINING_KEY = 'sleepTimerRemainingPausedTime';

/** Running out this much too late means that the page wasn't running. */
const SUSPENDED_MS = 60_000;

export const NO_TIMER: SleepTimerState = { endsAt: null, paused: false, remainingMs: 0 };

type Store = Pick<Storage, 'getItem'>;

/** Read a saved timer. `expired`: it ran out while the page was closed (clear it, don't pause). */
export function loadSleepTimer(storage: Store, now: number): { state: SleepTimerState; expired: boolean } {
  const savedEnd = storage.getItem(END_KEY);
  if (!savedEnd) return { state: NO_TIMER, expired: false };
  const endsAt = parseInt(savedEnd, 10);
  if (isNaN(endsAt)) return { state: NO_TIMER, expired: true };
  const savedRemaining = storage.getItem(REMAINING_KEY);
  if (storage.getItem(PAUSED_KEY) === 'true' && savedRemaining) {
    const remainingMs = parseInt(savedRemaining, 10);
    if (!isNaN(remainingMs)) return { state: { endsAt, paused: true, remainingMs }, expired: false };
  }
  return tickSleepTimer({ endsAt, paused: false, remainingMs: 0 }, now);
}

/** Advance a running timer to `now`; `expired` once it reaches 0:00. */
export function tickSleepTimer(state: SleepTimerState, now: number): { state: SleepTimerState; expired: boolean } {
  if (state.endsAt == null || state.paused) return { state, expired: false };
  const remainingMs = state.endsAt - now;
  if (Math.round(remainingMs / 1000) <= 0) return { state: NO_TIMER, expired: true };
  return { state: { ...state, remainingMs }, expired: false };
}

function storage(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

function save(values: Record<string, string | null>): void {
  const s = storage();
  if (!s) return;
  try {
    for (const [key, value] of Object.entries(values)) {
      if (value === null) s.removeItem(key);
      else s.setItem(key, value);
    }
  } catch {
    /* storage full/blocked: the timer still runs, it just won't survive a reload */
  }
}

const clearSaved = () => save({ [END_KEY]: null, [PAUSED_KEY]: null, [REMAINING_KEY]: null });

export type SleepTimerControls = Pick<SleepTimerApi, 'state' | 'start' | 'cancel' | 'togglePause'>;

/** The timer state and its actions; the actions are stable (they don't change as the countdown ticks). */
export function useSleepTimer(onExpire: () => void, toast: (message: string, kind?: ToastKind) => void): SleepTimerControls {
  const [initial] = useState(() => {
    const s = storage();
    return s ? loadSleepTimer(s, Date.now()) : { state: NO_TIMER, expired: false };
  });
  const [timer, setTimer] = useState<SleepTimerState>(initial.state);
  const onExpireRef = useRef(onExpire);
  useEffect(() => {
    onExpireRef.current = onExpire;
  }, [onExpire]);
  // togglePause reads the latest state from here, so it needn't change every second.
  const timerRef = useRef(timer);
  useEffect(() => {
    timerRef.current = timer;
  }, [timer]);

  useEffect(() => {
    if (initial.expired) clearSaved();
  }, [initial]);

  // Count down once a second while running.
  const { endsAt, paused } = timer;
  useEffect(() => {
    if (endsAt == null || paused) return;
    const id = setInterval(() => {
      const now = Date.now();
      const r = tickSleepTimer({ endsAt, paused: false, remainingMs: 0 }, now);
      if (r.expired) {
        clearSaved();
        // It ran out while the device had the page suspended (a phone locked
        // overnight): as after a reload, that is over, not a reason to pause now.
        if (now - endsAt < SUSPENDED_MS) onExpireRef.current();
      }
      setTimer(r.state);
    }, 1000);
    return () => clearInterval(id);
  }, [endsAt, paused]);

  const start = useCallback(
    (minutes: number) => {
      if (!(minutes > 0)) return;
      const ms = minutes * 60 * 1000;
      const end = Date.now() + ms;
      save({ [END_KEY]: String(end), [PAUSED_KEY]: null, [REMAINING_KEY]: null });
      setTimer({ endsAt: end, paused: false, remainingMs: ms });
      toast(`Sleep timer set for ${minutes} minute${minutes === 1 ? '' : 's'}.`);
    },
    [toast],
  );

  const cancel = useCallback(() => {
    clearSaved();
    setTimer(NO_TIMER);
    toast('Sleep timer canceled.');
  }, [toast]);

  const togglePause = useCallback(() => {
    const timer = timerRef.current;
    if (timer.endsAt == null) return;
    if (!timer.paused) {
      const remainingMs = Math.max(0, timer.endsAt - Date.now());
      save({ [PAUSED_KEY]: 'true', [REMAINING_KEY]: String(remainingMs) });
      setTimer({ endsAt: timer.endsAt, paused: true, remainingMs });
      toast('Sleep timer paused.');
    } else {
      const end = Date.now() + timer.remainingMs;
      save({ [END_KEY]: String(end), [PAUSED_KEY]: null, [REMAINING_KEY]: null });
      setTimer({ endsAt: end, paused: false, remainingMs: timer.remainingMs });
      toast('Sleep timer resumed.');
    }
  }, [toast]);

  return useMemo(() => ({ state: timer, start, cancel, togglePause }), [timer, start, cancel, togglePause]);
}
