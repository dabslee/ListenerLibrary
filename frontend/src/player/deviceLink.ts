// Keeps this player among the user's devices, and hands it what the others
// tell it to do. The server holds each question back until there is something.

import { getDeviceCommands, leaveDevice } from '../api/endpoints';
import { TAB_ID } from './device';
import type { PlayerEngine } from './engine';

/** After an error, or when the server doesn't hold the questions back. */
export const DEVICE_POLL_MS = 2000;
/** The server holds them back for up to 3 seconds. */
const TIMEOUT_MS = 6_000;
/** An answer that took this long was held back. */
const HELD_MS = 1000;

/** Runs until the function it returns is called. */
export function linkDevice(engine: PlayerEngine): () => void {
  let after = 0;
  let stopped = false;
  /** The devices last listed: the server answers at once when they are others. */
  let known: string | undefined;
  let asking: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const ask = async (hold = true) => {
    clearTimeout(timer);
    const controller = (asking = new AbortController());
    const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const askedAt = Date.now();
    let next = DEVICE_POLL_MS;
    try {
      const { commands, devices } = await getDeviceCommands(
        {
          device_id: engine.deviceId,
          client: TAB_ID,
          name: engine.snapshot.deviceName,
          playing: engine.snapshot.isPlaying ? 1 : 0,
          after,
          hold: hold ? 1 : 0,
          ...(known === undefined ? {} : { known }),
        },
        { signal: controller.signal },
      );
      if (controller !== asking) return;
      engine.setDevices(devices ?? []);
      known = devices?.map((d) => d.device_id).join(',');
      for (const command of commands ?? []) {
        after = command.id;
        engine.obey(command);
      }
      // At once after the first, which wasn't held.
      if (!hold || commands?.length || Date.now() - askedAt >= HELD_MS) next = 0;
    } catch {
      if (controller !== asking) return;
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
    void ask(false);
  };

  const leave = () => {
    clearTimeout(timer);
    const last = asking;
    asking = null;
    last?.abort();
    void leaveDevice(engine.deviceId, TAB_ID).catch(() => {});
  };
  /** Back from the browser's page cache. */
  const comeBack = (event: PageTransitionEvent) => {
    if (event.persisted) void ask(false);
  };

  // The first one isn't held, so that the others are known at once.
  void ask(false);
  document.addEventListener('visibilitychange', askNow);
  window.addEventListener('online', askNow);
  window.addEventListener('pagehide', leave);
  window.addEventListener('pageshow', comeBack);
  return () => {
    stopped = true;
    clearTimeout(timer);
    const last = asking;
    asking = null;
    last?.abort();
    document.removeEventListener('visibilitychange', askNow);
    window.removeEventListener('online', askNow);
    window.removeEventListener('pagehide', leave);
    window.removeEventListener('pageshow', comeBack);
  };
}
