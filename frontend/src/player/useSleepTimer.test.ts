import { describe, expect, it } from 'vitest';
import { NO_TIMER, loadSleepTimer, tickSleepTimer } from './useSleepTimer';

const store = (values: Record<string, string>) => ({ getItem: (k: string) => values[k] ?? null });

describe('loadSleepTimer', () => {
  it('has no timer when nothing is saved', () => {
    expect(loadSleepTimer(store({}), 0)).toEqual({ state: NO_TIMER, expired: false });
  });

  it('resumes a running timer', () => {
    const r = loadSleepTimer(store({ sleepTimerEndTime: '70000' }), 10_000);
    expect(r).toEqual({ state: { endsAt: 70_000, paused: false, remainingMs: 60_000 }, expired: false });
  });

  it('restores a paused timer with its frozen remainder', () => {
    const r = loadSleepTimer(
      store({ sleepTimerEndTime: '5000', isSleepTimerPaused: 'true', sleepTimerRemainingPausedTime: '42000' }),
      999_999,
    );
    expect(r).toEqual({ state: { endsAt: 5_000, paused: true, remainingMs: 42_000 }, expired: false });
  });

  it('reports a timer that ran out while away', () => {
    expect(loadSleepTimer(store({ sleepTimerEndTime: '5000' }), 10_000)).toEqual({ state: NO_TIMER, expired: true });
    expect(loadSleepTimer(store({ sleepTimerEndTime: 'junk' }), 0).expired).toBe(true);
  });
});

describe('tickSleepTimer', () => {
  it('counts down and expires at 0:00', () => {
    const running = { endsAt: 10_000, paused: false, remainingMs: 5_000 };
    expect(tickSleepTimer(running, 7_000)).toEqual({ state: { ...running, remainingMs: 3_000 }, expired: false });
    expect(tickSleepTimer(running, 9_600)).toEqual({ state: NO_TIMER, expired: true });
  });

  it('leaves paused and absent timers alone', () => {
    const paused = { endsAt: 10_000, paused: true, remainingMs: 4_000 };
    expect(tickSleepTimer(paused, 50_000)).toEqual({ state: paused, expired: false });
    expect(tickSleepTimer(NO_TIMER, 50_000)).toEqual({ state: NO_TIMER, expired: false });
  });
});
