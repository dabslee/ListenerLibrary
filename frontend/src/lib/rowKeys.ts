// Keyboard activation of clickable list rows (div role="button" tabIndex=0).

/**
 * Keys that play a focused track row: Enter only. A mouse click focuses the
 * row, and Space must then still reach the player's global play/pause
 * shortcut (as on the old pages, whose rows could not take focus) instead of
 * restarting the clicked track.
 */
export function isRowActivationKey(e: Pick<KeyboardEvent, 'key'>): boolean {
  return e.key === 'Enter';
}
