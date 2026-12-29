import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type { SessionCommand } from '../api/types';
import { COMMANDS_POLL_MS, receiveCommands } from './commands';

vi.mock('../api/endpoints', () => ({ getSessionCommands: vi.fn() }));
import { getSessionCommands } from '../api/endpoints';

const command = (id: number): SessionCommand => ({ id, username: 'bob', action: 'pause', value: null, track_id: 1 });
const asked = () => vi.mocked(getSessionCommands).mock.calls.map((call) => call[2]);
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const never = () => new Promise<never>(() => {});

let stop = () => {};
const ran: number[] = [];
const start = () => (stop = receiveCommands(7, 'tab', (c) => ran.push(c.id)));

beforeEach(() => {
  vi.useFakeTimers();
  ran.length = 0;
  vi.mocked(getSessionCommands).mockImplementation(never);
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('receiveCommands', () => {
  it('runs what comes once, and asks for what is after it at once', async () => {
    vi.mocked(getSessionCommands).mockResolvedValueOnce({ commands: [command(3), command(4)] });
    start();
    await pass(0);
    expect(ran).toEqual([3, 4]);
    expect(asked()).toEqual([0, 4]);
  });

  it('asks a little later after an error, or when it was not held back', async () => {
    vi.mocked(getSessionCommands).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ commands: [] });
    start();
    await pass(COMMANDS_POLL_MS - 1);
    expect(asked()).toHaveLength(1);
    await pass(1);
    expect(asked()).toHaveLength(2);
    await pass(COMMANDS_POLL_MS);
    expect(asked()).toHaveLength(3);
  });

  it('ends with the session, or when it is stopped', async () => {
    vi.mocked(getSessionCommands).mockRejectedValueOnce(new ApiError(404, 'over'));
    start();
    await pass(60_000);
    expect(asked()).toHaveLength(1);

    let answer = (_: { commands: SessionCommand[] }) => {};
    vi.mocked(getSessionCommands).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    start();
    stop();
    answer({ commands: [command(5)] });
    await pass(60_000);
    expect(asked()).toHaveLength(2);
    expect(ran).toEqual([]);
  });
});
