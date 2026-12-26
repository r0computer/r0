// NIGHT-2p: test USDC on its way. A user copies the wallet address (or shows its QR, or opens the faucet), goes to
// the faucet or another wallet app, sends, and comes back: the balance shown was the old one until they found "Check
// test USDC balance", and many tried "Buy credits" first and were told the wallet was empty. Now, after one of those
// steps, r0 reads the balance again when the page comes back and every 15 s while it is shown, for 3 minutes, and stops
// as soon as it went up. Reads go through r0's relay, as the button's do; nothing runs while the page is hidden.

export const WATCH_MS = 3 * 60_000, EVERY_MS = 15_000;
type Doc = { visibilityState: string; addEventListener(t: string, f: () => void): void; removeEventListener(t: string, f: () => void): void };
export interface Clock { now(): number; every(f: () => void, ms: number): () => void }
const realClock: Clock = { now: () => Date.now(), every: (f, ms) => { const t = setInterval(f, ms); return () => clearInterval(t); } };

/** Reads `read()` until it is above `before` (a decimal string, or undefined when not known: then any first read
 *  counts as the start), at most WATCH_MS. `on` gets each new value and whether it went up. Returns the way to stop. */
export function watchFunds(read: () => Promise<string>, before: string | undefined, on: (v: string, up: boolean) => void,
  doc: Doc | undefined = globalThis.document as any, clock: Clock = realClock): () => void {
  const start = clock.now();
  let base = before === undefined ? undefined : Number(before), done = false, busy = false;
  const stop = () => { if (done) return; done = true; off(); doc?.removeEventListener('visibilitychange', tick); };
  async function tick() {
    if (done || busy || (doc && doc.visibilityState !== 'visible')) return;
    if (clock.now() - start > WATCH_MS) { stop(); return; }
    busy = true;
    try {
      const v = await read(); if (done) return;
      const n = Number(v), up = base !== undefined && Number.isFinite(n) && n > base;
      if (base === undefined && Number.isFinite(n)) base = n;
      on(v, up);
      if (up) stop();
    } catch { /* a failed read: the next one tries again */ } finally { busy = false; }
  }
  const off = clock.every(() => void tick(), EVERY_MS);
  doc?.addEventListener('visibilitychange', tick);
  return stop;
}
