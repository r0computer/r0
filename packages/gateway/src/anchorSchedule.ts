// When the next anchoring round is due. The time of the last round is kept on disk: a timer that starts again with every
// restart never fires when the gateway is restarted more often than once an hour (seen 2026-12-21: 11 receipts waited
// 11 hours).
import fs from 'node:fs';

export class AnchorSchedule {
  private last = 0;
  constructor(private file: string, readonly everyMs: number, private now: () => number = Date.now) {
    try { const t = Number(JSON.parse(fs.readFileSync(file, 'utf8')).last); if (t > 0 && t <= now()) this.last = t; } catch { /* first run */ }
  }
  /** Unix ms of the next round (now, when one is overdue). */
  nextAt(): number { return Math.max(this.now(), this.last + this.everyMs); }
  /** Runs `round` when due, and again after every interval. A round that fails counts: the next one retries. */
  start(round: () => Promise<void>, minDelayMs = 20_000): void {
    const arm = (floor: number) => setTimeout(async () => {
      this.last = this.now();
      try { fs.writeFileSync(this.file, JSON.stringify({ last: this.last }) + '\n', { mode: 0o600 }); } catch { /* the timer still runs */ }
      try { await round(); } catch { /* logged by the round */ }
      arm(0);
    }, Math.max(floor, this.nextAt() - this.now())).unref();
    arm(minDelayMs);
  }
}
