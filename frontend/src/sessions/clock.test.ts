import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ServerClock } from './clock';

beforeEach(() => void vi.useFakeTimers({ now: 1_700_000_000_000 }));
afterEach(() => void vi.useRealTimers());

/** An answer that arrives now, `up` and `down` ms on its way; the server is an hour ahead. */
const sample = (clock: ServerClock, up: number, down: number, waited = 0) =>
  clock.sample(Date.now() - up - waited - down, Date.now(), Date.now() - down + 3_600_000, waited);
const error = (clock: ServerClock) => clock.now()! - Date.now() - 3_600_000;

it('goes by the quickest answer, also after slower ones', () => {
  const clock = new ServerClock();
  expect(clock.now()).toBeNull();
  sample(clock, 20, 20);
  for (let i = 0; i < 20; i++) {
    vi.advanceTimersByTime(5000);
    sample(clock, 600, 40);
    expect(error(clock)).toBeCloseTo(0);
  }
});

it('leaves out what the server waited', () => {
  const clock = new ServerClock();
  sample(clock, 30, 30, 8000);
  expect(error(clock)).toBeCloseTo(0);
});

it('starts over when the device\'s clock was set', () => {
  const clock = new ServerClock();
  sample(clock, 20, 20);
  vi.setSystemTime(Date.now() - 10_000);
  clock.sample(Date.now() - 200, Date.now(), Date.now() - 100 + 3_610_000);
  expect(clock.now()! - Date.now()).toBeCloseTo(3_610_000);
});
