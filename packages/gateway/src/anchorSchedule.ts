// When the next anchoring round is due. The time of the last round that sent something is kept on disk: a timer that
// starts again with every restart never fires when the gateway is restarted more often than the interval (seen
// 2026-12-21: 11 receipts waited 11 hours). An empty round writes nothing (ANCHOR-1min).
// ANCHOR-1min (owner, 2026-12-28): one round a minute; the interval grows when the day's mainnet spending gets near
// the limit (anchorEvery) and is a minute again after 00:00 UTC, when the day's count starts over.
import fs from 'node:fs';

const DAY = 86_400_000;
/** Start of the next UTC day after t. */
export const nextUtcDay = (t: number) => Math.floor(t / DAY) * DAY + DAY;

/** ANCHOR-1min (1): the interval for the share of today's limit already spent: from half on every 10 minutes, from 80
 *  percent on every hour. Without a limit (test networks) always the base interval. */
export function anchorEvery(baseMs: number, spentShare?: number): number {
  if (spentShare === undefined || !Number.isFinite(spentShare)) return baseMs;
  if (spentShare >= 0.8) return Math.max(baseMs, 3600_000);
  if (spentShare >= 0.5) return Math.max(baseMs, 600_000);
  return baseMs;
}

export class AnchorSchedule {
  private last = 0;
  private every: () => number;
  constructor(private file: string, every: number | (() => number), private now: () => number = Date.now) {
    this.every = typeof every === 'number' ? () => every : every;
    try { const t = Number(JSON.parse(fs.readFileSync(file, 'utf8')).last); if (t > 0 && t <= now()) this.last = t; } catch { /* first run */ }
  }
  /** The interval now (it changes with the day's spending). */
  everyMs(): number { return this.every(); }
  /** Unix ms of the next round (now, when one is overdue). A slowed-down round never waits past the start of the next
   *  UTC day: then the day's count is empty again and the interval is short again. */
  nextAt(): number { return Math.max(this.now(), this.dueAt()); }
  /** When the next round is planned, also when that time has passed (a round is running or about to): a value that
   *  does not change with every call, for lists that answer 304 while nothing changed. */
  dueAt(): number {
    const every = this.every();
    let at = this.last + every;
    if (this.last && at > nextUtcDay(this.last)) at = Math.min(at, nextUtcDay(this.last) + 1_000);
    return at;
  }
  /** Runs `round` when due, and again after every interval; never two at once (the next is armed when one has ended).
   *  A round that resolves to true sent or changed something: only then is its time written to disk. A round that
   *  fails counts as one: the next one retries. */
  start(round: () => Promise<boolean | void>, minDelayMs = 20_000): void {
    const arm = (floor: number) => setTimeout(async () => {
      const at = this.now();
      let did: boolean | void = false;
      try { did = await round(); } catch { did = true; /* logged by the round */ }
      this.last = at;
      if (did) try { fs.writeFileSync(this.file, JSON.stringify({ last: this.last }) + '\n', { mode: 0o600 }); } catch { /* the timer still runs */ }
      arm(0);
    }, Math.max(floor, this.nextAt() - this.now())).unref();
    arm(minDelayMs);
  }
}
