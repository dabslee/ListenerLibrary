import { useSleepTimerControls } from '../../player/context';
import { formatCountdown } from '../../player/logic';
import { useAppModals } from '../AppModals';

/** The running sleep timer; opens its dialog. Nothing while none is set. */
export default function SleepChip() {
  // The countdown ticks every second: only this re-renders, not the shell.
  const { state, stopAtEnd } = useSleepTimerControls();
  const { openSleepTimer } = useAppModals();
  if (!stopAtEnd && state.endsAt === null && !state.paused) return null;
  return (
    <button
      type="button"
      className={`sleep-chip${state.paused ? ' timer-paused' : ''}`}
      id="sleep-timer-display"
      title="Sleep timer"
      onClick={openSleepTimer}
    >
      <i className="fas fa-moon" aria-hidden="true"></i>
      <span className="tabular">{stopAtEnd ? 'End of track' : formatCountdown(state.remainingMs)}</span>
    </button>
  );
}
