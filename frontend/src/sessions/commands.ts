// What the guests who may control the host's player press (follower.ts), for
// that player: the server holds each question back until there is something.

import { ApiError } from '../api/client';
import { getSessionCommands } from '../api/endpoints';
import type { SessionCommand } from '../api/types';

/** After an error, or when the server doesn't hold the questions back. */
export const COMMANDS_POLL_MS = 1000;
/** The server holds them back for up to 8 seconds. */
const TIMEOUT_MS = 12_000;
/** An answer that took this long was held back. */
const HELD_MS = 1000;

/** Calls `run` with each until the function it returns is called. */
export function receiveCommands(id: number, client: string, run: (command: SessionCommand) => void): () => void {
  let after = 0;
  let stopped = false;
  let asking: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const ask = async () => {
    clearTimeout(timer);
    const controller = (asking = new AbortController());
    const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const askedAt = Date.now();
    let next = COMMANDS_POLL_MS;
    try {
      const { commands } = await getSessionCommands(id, client, after, { signal: controller.signal });
      if (controller !== asking) return;
      for (const command of commands) {
        after = command.id;
        run(command);
      }
      if (commands.length || Date.now() - askedAt >= HELD_MS) next = 0;
    } catch (err) {
      if (controller !== asking) return;
      // It is over, which the reporter finds out, too.
      if (err instanceof ApiError && err.status === 404) return;
    } finally {
      clearTimeout(timeout);
    }
    if (stopped) return;
    // Not by a timer when it is at once: those of a hidden tab without sound can take a minute.
    if (next) timer = setTimeout(() => void ask(), next);
    else void ask();
  };
  /** Not to wait for an answer that may never come (the device slept, or changed networks). */
  const askNow = () => {
    if (document.visibilityState !== 'visible') return;
    asking?.abort();
    void ask();
  };

  void ask();
  document.addEventListener('visibilitychange', askNow);
  window.addEventListener('online', askNow);
  return () => {
    stopped = true;
    clearTimeout(timer);
    const last = asking;
    asking = null;
    last?.abort();
    document.removeEventListener('visibilitychange', askNow);
    window.removeEventListener('online', askNow);
  };
}
