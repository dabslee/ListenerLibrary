// Where the seek bar is being dragged to. The audio only jumps there when it is
// let go (SeekBar in Controls.tsx); the text already goes along.

import { useSyncExternalStore } from 'react';
import { usePlayerTime } from './context';

let scrub: number | null = null;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Seconds into the current track, or null when nobody is dragging. */
export function setScrub(seconds: number | null): void {
  if (seconds === scrub) return;
  scrub = seconds;
  listeners.forEach((listener) => listener());
}

export const getScrub = () => scrub;

export const useScrub = (): number | null => useSyncExternalStore(subscribe, getScrub);
/** Only whether it is being dragged: doesn't render again for every move. */
export const useScrubbing = (): boolean => useSyncExternalStore(subscribe, () => scrub !== null);

/** The time the text should be at: where the seek bar is dragged to, else what is playing. */
export function useTextTime(): { time: number; scrubbing: boolean } {
  const scrubbed = useScrub();
  const { position } = usePlayerTime();
  return { time: scrubbed ?? position, scrubbing: scrubbed !== null };
}
