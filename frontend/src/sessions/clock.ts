// The server's clock, as well as it can be known from here. Host and guests
// tell each other places in the audio by it, so it must not move by itself:
// what it is off by is heard as a skip.

/** Samples that count: enough for a quick one to be among them, not so many that a drifting clock shows. */
const KEPT = 30;
const KEPT_MS = 3 * 60_000;

interface Sample {
  /** Add to Date.now() to get server time. */
  offsetMs: number;
  rttMs: number;
  atMs: number;
}

export class ServerClock {
  private samples: Sample[] = [];

  /** A request and its answer (Date.now()), and what the server's clock said in between. `waitedMs`: how long
   *  the server held the request back before that. */
  sample(sentAtMs: number, receivedAtMs: number, serverMs: number, waitedMs = 0): void {
    const rttMs = receivedAtMs - sentAtMs - waitedMs;
    if (!isFinite(serverMs) || serverMs <= 0 || receivedAtMs < sentAtMs) return;
    const taken: Sample = { offsetMs: serverMs - (receivedAtMs - Math.max(0, rttMs) / 2), rttMs: Math.max(0, rttMs), atMs: receivedAtMs };
    const best = this.best();
    // They can't both be right: this device's clock was set.
    if (best && Math.abs(taken.offsetMs - best.offsetMs) > (taken.rttMs + best.rttMs) / 2 + 50) this.samples = [];
    this.samples = [...this.samples, taken].filter((s) => Math.abs(taken.atMs - s.atMs) < KEPT_MS).slice(-KEPT);
  }

  /** The quickest answer tells it best. */
  private best(): Sample | undefined {
    return this.samples.reduce<Sample | undefined>((best, s) => (best && best.rttMs <= s.rttMs ? best : s), undefined);
  }

  /** null before the first answer. */
  now(): number | null {
    const best = this.best();
    return best ? Date.now() + best.offsetMs : null;
  }
}
