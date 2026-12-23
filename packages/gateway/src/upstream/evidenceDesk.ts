// P6j: fetches Chutes evidence for many devices within the provider's limit, measured 2026-12-21: one fetch per model
// and minute (429 with retry-after), models independent of each other. Before this, every fetch waited in one queue,
// so a check could outlast the web server's 60 s and end as a bare 504.
//   - each model has its own window; a fetch starts when the window is free
//   - devices that wait for the same model share the next fetch: its nonce is a Merkle root over their nonces
//     (packages/attest/src/nonceBatch.ts). A device that did not say it understands that gets a fetch of its own.
//   - nobody is held longer than HOLD_MS: the answer then says in how many seconds to ask again
// U-slowev (2026-12-23): some models' evidence takes the provider longer than the old fixed 25 s (GLM 5.1: 31 s every
// time, 2 MB), so it was cut off and the model stayed "Not checked yet" for every device. Now a fetch may run until
// ANSWER_BY_MS after the longest-waiting device arrived (the web server in front gives up at 60 s), and a model whose
// last fetch was slow holds devices for a shorter time, so that the hold and the fetch still fit.
import { batchNonces, MAX_BATCH, type NonceBatch } from '../../../attest/src/nonceBatch.ts';

export const WINDOW_MS = 61_000, HOLD_MS = 28_000, FETCH_MS = 25_000, MAX_PARALLEL = 6;
/** Time from a device's arrival by which its evidence must be in, leaving room for the instance list and the way back. */
export const ANSWER_BY_MS = 50_000, MIN_HOLD_MS = 5_000;
/** How long devices may be held for a model whose last fetch took `took` ms (with a quarter more as margin). */
export function holdFor(took: number | undefined, hold = HOLD_MS, answerBy = ANSWER_BY_MS): number {
  return took === undefined ? hold : Math.max(Math.min(hold, MIN_HOLD_MS), Math.min(hold, answerBy - took * 1.25));
}
/** How long a fetch may run when the longest-waiting device arrived `waited` ms ago: never less than the old FETCH_MS. */
export function fetchFor(waited: number, answerBy = ANSWER_BY_MS): number { return Math.max(FETCH_MS, answerBy - waited); }
/** `n`: position in the shared fetch (0 for the first), so callers can share one instance list too. */
export type Desk = { ok: true; status: number; text: string; batch?: NonceBatch; n: number } | { ok: false; retryAfter: number };
interface Waiter { nonce: string; batch: boolean; at: number; resolve: (d: Desk) => void }
interface Slot { nextAt: number; waiting: Waiter[]; timer?: ReturnType<typeof setTimeout>; busy: boolean; /** ms the last fetch took (or ran before it was cut off) */ took?: number }
/** `go` gets the nonce to ask for and a signal that ends the fetch when the devices can wait no longer. */
export type Go = (nonce: string, signal: AbortSignal) => Promise<Response>;

/** For r0's own rounds: asks again after the stated wait (at most twice). A 503 that is still "not now" is returned as
 *  it is; the caller must not read it as a failed check. */
export async function askAgain<T extends { status: number; body: Uint8Array }>(ask: () => Promise<T | undefined>, sleep: (ms: number) => Promise<unknown> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<T | undefined> {
  for (let k = 0; ; k++) {
    const r = await ask(), s = retryAfterOf(r);
    if (!s || k >= 2) return r;
    await sleep(s * 1000);
  }
}
/** Seconds to wait when an answer says "not now", else undefined. */
export function retryAfterOf(r: { status: number; body: Uint8Array } | undefined): number | undefined {
  if (r?.status !== 503) return undefined;
  try { const s = Number(JSON.parse(new TextDecoder().decode(r.body))?.retryAfter); return s > 0 && s <= 90 ? s : undefined; } catch { return undefined; }
}

export class EvidenceDesk {
  private slots = new Map<string, Slot>();
  private running = 0;
  private idle: (() => void)[] = [];
  constructor(private o: { now?: () => number; windowMs?: number; holdMs?: number; gatherMs?: number; answerByMs?: number } = {}) {}
  private hold(s: Slot) { return holdFor(s.took, this.o.holdMs ?? HOLD_MS, this.o.answerByMs ?? ANSWER_BY_MS); }
  private now() { return (this.o.now ?? Date.now)(); }

  /** Evidence for `nonce`. `go` fetches with the nonce it is given; the same key must always mean the same request. */
  get(key: string, nonce: string, batch: boolean, go: Go): Promise<Desk> {
    const s = this.slots.get(key) ?? { nextAt: 0, waiting: [], busy: false };
    this.slots.set(key, s);
    const hold = this.hold(s), wait = s.nextAt - this.now();
    // Asked to come back a little before the window opens, so that everyone who waits lands in the same fetch.
    // Those who cannot share are served one per window, so they also wait behind each other.
    const ahead = batch ? 0 : s.waiting.filter((w) => !w.batch).length;
    if (wait > hold || ahead > 0 || s.waiting.length >= MAX_BATCH) return Promise.resolve({ ok: false, retryAfter: Math.max(1, Math.ceil((wait + ahead * (this.o.windowMs ?? WINDOW_MS) - hold / 2) / 1000)) });
    return new Promise((resolve) => { s.waiting.push({ nonce, batch, at: this.now(), resolve }); this.plan(s, go); });
  }

  private plan(s: Slot, go: Go) {
    if (s.timer || s.busy || !s.waiting.length) return;
    s.timer = setTimeout(() => { s.timer = undefined; void this.serve(s, go); }, Math.max(this.o.gatherMs ?? 50, s.nextAt - this.now()));
  }

  private async serve(s: Slot, go: Go) {
    s.busy = true;
    if (this.running >= MAX_PARALLEL) await new Promise<void>((r) => this.idle.push(r)); else this.running++;
    // The one who waited longest decides: alone when it cannot share, else everyone who can.
    const group = s.waiting[0].batch ? s.waiting.filter((w) => w.batch) : [s.waiting[0]];
    s.waiting = s.waiting.filter((w) => !group.includes(w));
    const window = this.o.windowMs ?? WINDOW_MS;
    s.nextAt = this.now() + window;
    let answer: (i: number) => Desk;
    try {
      const b = group.length > 1 ? batchNonces(group.map((w) => w.nonce)) : undefined;
      const started = this.now();
      const signal = AbortSignal.timeout(fetchFor(started - Math.min(...group.map((w) => w.at)), this.o.answerByMs ?? ANSWER_BY_MS));
      let r: Response, text: string;
      try { r = await go(b?.root ?? group[0].nonce, signal); text = await r.text(); }
      finally { s.took = this.now() - started; }
      if (r.status === 429) {
        const after = Number(r.headers.get('retry-after') ?? 'NaN');
        const ms = Number.isFinite(after) && after >= 0 ? Math.min(after * 1000 + 500, window) : window;
        s.nextAt = this.now() + ms;
        answer = () => ({ ok: false, retryAfter: Math.max(1, Math.ceil(ms / 1000)) });
      } else answer = (i) => ({ ok: true, status: r.status, text, batch: b?.proofs[i], n: i });
    } catch { answer = (i) => ({ ok: true, status: 502, text: '', n: i }); }
    group.forEach((w, i) => w.resolve(answer(i)));
    const next = this.idle.shift(); if (next) next(); else this.running--;
    s.busy = false;
    // Whoever is left may now have to wait longer than we hold a request: send them away with a time.
    const hold = this.hold(s);
    if (s.nextAt - this.now() > hold) for (const w of s.waiting.splice(0)) w.resolve({ ok: false, retryAfter: Math.max(1, Math.ceil((s.nextAt - this.now() - hold / 2) / 1000)) });
    this.plan(s, go);
  }
}
