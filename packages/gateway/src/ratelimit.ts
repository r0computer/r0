// In-memory sliding-window limiter. Keys are hashed with a per-process random salt that rotates daily, so no
// raw IP is ever kept and nothing survives a restart or a day.
import { createHash, randomBytes } from 'node:crypto';

export class RateLimiter {
  private hits = new Map<string, number[]>();
  private salt = randomBytes(16);
  private saltDay = new Date().toISOString().slice(0, 10);
  constructor(private limit: number, private windowMs: number) {}
  private key(k: string) {
    const d = new Date().toISOString().slice(0, 10);
    if (d !== this.saltDay) { this.salt = randomBytes(16); this.saltDay = d; this.hits.clear(); }
    return createHash('sha256').update(this.salt).update(k).digest('base64').slice(0, 22);
  }
  private calls = 0;
  /** Drops keys with no hit inside the window, so many one-off clients cannot grow memory without bound. */
  prune(now = Date.now()) {
    for (const [k, arr] of this.hits) if (!arr.length || arr[arr.length - 1] <= now - this.windowMs) this.hits.delete(k);
  }
  get size() { return this.hits.size; }
  /** returns remaining allowance after counting this hit, or -1 if over the limit */
  hit(k: string, cost = 1, now = Date.now()): number {
    if (++this.calls % 1000 === 0 || this.hits.size > 100_000) this.prune(now);
    const h = this.key(k);
    const arr = (this.hits.get(h) ?? []).filter((t) => t > now - this.windowMs);
    if (arr.length + cost > this.limit) { this.hits.set(h, arr); return -1; }
    for (let i = 0; i < cost; i++) arr.push(now);
    this.hits.set(h, arr);
    return this.limit - arr.length;
  }
  remaining(k: string, now = Date.now()): number {
    const arr = (this.hits.get(this.key(k)) ?? []).filter((t) => t > now - this.windowMs);
    return this.limit - arr.length;
  }
}

/**
 * Global cap for work that costs an upstream call (attestation reports, NVIDIA checks): at most `perMin` starts per
 * minute and `concurrent` at once, across all clients. Beyond that callers get "busy" (503) instead of piling up
 * requests at the providers.
 */
export class Gate {
  private active = 0;
  private rate: RateLimiter;
  constructor(perMin: number, private concurrent: number) { this.rate = new RateLimiter(perMin, 60_000); }
  async run<T>(f: () => Promise<T>, busy: () => T): Promise<T> {
    if (this.active >= this.concurrent || this.rate.hit('*') < 0) return busy();
    this.active++;
    try { return await f(); } finally { this.active--; }
  }
}
