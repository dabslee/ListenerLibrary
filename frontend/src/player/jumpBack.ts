// The way back after a jump: where the listener was before they dragged the
// seek bar, tapped a sentence or went elsewhere in the book. It is offered for
// a while (JumpBackButton.tsx), as the jump may have been an accident.

import { useLayoutEffect, useSyncExternalStore, type RefObject } from 'react';
import { usePlayerTime } from './context';

/** How long the way back is offered. */
export const OFFER_MS = 15_000;
/** Jumps no longer than this (seconds) aren't worth a way back: the skip buttons do that. */
export const MIN_JUMP_S = 5;

export type JumpBackPoint =
  /** In the audio. */
  | { kind: 'audio'; trackId: number; position: number }
  /** In the pages of the e-reader; `label` says where ("page 12", "31%"). */
  | { kind: 'page'; label: string; go: () => void };

export interface JumpBackOffer {
  point: JumpBackPoint;
  /** Goes up when the offer is made again, so that its time starts over. */
  times: number;
}

let offer: JumpBackOffer | null = null;
const listeners = new Set<() => void>();
/** Set while the audio isn't the listener's to move: in someone's shared session. */
let audioLocked = false;

export function lockAudioJumps(locked: boolean): void {
  audioLocked = locked;
  if (locked) endJumpBack('audio');
}

function change(next: JumpBackOffer | null) {
  if (next === offer) return;
  offer = next;
  listeners.forEach((listener) => listener());
}

/**
 * Call it before a jump, with where the listener is. While a way back is still
 * offered, it keeps leading to where they were at first: someone who is looking
 * for a place jumps a few times.
 */
export function offerJumpBack(point: JumpBackPoint): void {
  change(offer?.point.kind === point.kind ? { point: offer.point, times: offer.times + 1 } : { point, times: 0 });
}

/** Used, dismissed or too old. With `kind`, only an offer of that kind. */
export function endJumpBack(kind?: JumpBackPoint['kind']): void {
  if (!kind || offer?.point.kind === kind) change(null);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** A place in the audio. */
interface AudioPlace {
  trackId: number;
  position: number;
}

/** Before the audio goes from one place to another: offer the way back, unless it isn't far. */
export function offerAudioJumpBack(from: AudioPlace, to: AudioPlace): void {
  if (audioLocked) return;
  // Five seconds with the arrow keys can come out as a hair more.
  if (from.trackId !== to.trackId || Math.abs(to.position - from.position) > MIN_JUMP_S + 0.01) {
    offerJumpBack({ kind: 'audio', trackId: from.trackId, position: from.position });
  }
}

/** Keeps the time in `at`, for what needs it when something is tapped but shouldn't render along with it. */
export function PositionKeeper({ at }: { at: RefObject<number> }) {
  const { position } = usePlayerTime();
  useLayoutEffect(() => {
    at.current = position;
  }, [at, position]);
  return null;
}

export const getJumpBack = () => offer;
export const useJumpBack = (): JumpBackOffer | null => useSyncExternalStore(subscribe, getJumpBack);
