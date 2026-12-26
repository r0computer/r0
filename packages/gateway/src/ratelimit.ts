// In-memory sliding-window limiter. Keys are hashed with a per-process random salt that rotates daily, so no
// raw IP is ever kept and nothing survives a restart or a day.
import { createHash, randomBytes } from 'node:crypto';

export class RateLimiter {
  private hits = new Map<string, number[]>();
  private salt = randomBytes(16);
  private saltDay = new Date().toISOString().slice(0, 10);
  private lastPrune = 0;
  /** SA-memsoak: `maxKeys` bounds memory. With a day-long window (free tier, Shielded trial) pruning frees almost
   *  nothing, so many one-off addresses (an IPv6 /44 holds a million /64s) once grew the table without bound and made
   *  every hit scan it. Now a full table refuses new keys until entries expire; known keys keep their counts. */
  /** FREE-day: `limit` may be a function, read at every call, so a limit that ends at a set time goes back by itself. */
  constructor(private limitOf: number | (() => number), private windowMs: number, private maxKeys = 200_000) {}
  private get limit(): number { return typeof this.limitOf === 'function' ? this.limitOf() : this.limitOf; }
  private key(k: string) {
    const d = new Date().toISOString().slice(0, 10);
    if (d !== this.saltDay) { this.salt = randomBytes(16); this.saltDay = d; this.hits.clear(); }
    return createHash('sha256').update(this.salt).update(k).digest('base64').slice(0, 22);
  }
  private calls = 0;
  /** Drops keys with no hit inside the window, so many one-off clients cannot grow memory without bound. */
  prune(now = Date.now()) {
    this.lastPrune = now;
    for (const [k, arr] of this.hits) if (!arr.length || arr[arr.length - 1] <= now - this.windowMs) this.hits.delete(k);
  }
  get size() { return this.hits.size; }
  /** True when a key not seen yet would be refused (the table is full). */
  full(k: string, now = Date.now()): boolean { return !this.hits.has(this.key(k)) && this.hits.size >= this.maxKeys && (this.prune(now), this.hits.size >= this.maxKeys); }
  /** returns remaining allowance after counting this hit, or -1 if over the limit (or a new key while the table is full) */
  hit(k: string, cost = 1, now = Date.now()): number {
    // A big table is swept at most once a second, never on every hit (a scan per hit made each request O(table)).
    if (++this.calls % 1000 === 0 || (this.hits.size > this.maxKeys / 2 && now - this.lastPrune >= 1000)) this.prune(now);
    const h = this.key(k);
    const had = this.hits.get(h);
    if (!had && this.hits.size >= this.maxKeys) return -1;
    const arr = (had ?? []).filter((t) => t > now - this.windowMs);
    if (arr.length + cost > this.limit) { if (had) this.hits.set(h, arr); return -1; }
    for (let i = 0; i < cost; i++) arr.push(now);
    this.hits.set(h, arr);
    return this.limit - arr.length;
  }
  /** Gives back `cost` hits counted for `k` (work that was refused after it was counted). */
  give(k: string, cost = 1): void {
    const h = this.key(k), arr = this.hits.get(h);
    if (!arr) return;
    arr.splice(Math.max(0, arr.length - cost), cost);
    if (!arr.length) this.hits.delete(h);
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

/** SEC-self: the key the free tier counts by. An IPv6 user usually holds a whole /64 (2^64 addresses), so it is counted
 *  as one; IPv4 (also IPv4-mapped IPv6) per address. */
export function freeKey(ip: string): string {
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (v4 || !ip.includes(':')) return v4 ? v4[1] : ip;
  const [head, tail = ''] = ip.toLowerCase().split('%')[0].split('::');
  const h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  const full = ip.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  return full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}
