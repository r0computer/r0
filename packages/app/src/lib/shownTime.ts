// NIGHT-51b: time that counts only while r0 is on screen.
// On a phone the wallet is another app: r0's page goes to the background while the user unlocks the wallet, reads the
// request and confirms it, and a phone may freeze a background page for many minutes. Waits measured on the wall clock
// ran out there: the 60 s "the wallet has not answered" stop fired while the user was still in the wallet app (the
// network switch or signature they then gave was thrown away), and after a frozen page woke up, a transaction watch
// whose first read failed (the phone cuts a frozen page's connections) said "not confirmed after 15 minutes" at once,
// although the transaction had landed. Now these waits count only the time the page was visible, and a page that comes
// back gets a short grace before any wait ends, as the wallet's answer usually arrives right then.

type Doc = { visibilityState?: string; addEventListener?: (t: string, f: () => void) => void; removeEventListener?: (t: string, f: () => void) => void };
const docOf = (): Doc | undefined => (globalThis as { document?: Doc }).document;

/** After the page is visible again, at least this long before a wait may end. */
export const RETURN_GRACE_MS = 10_000;

export interface ShownClock {
  /** milliseconds the page was visible since the clock started */
  shown(): number;
  /** true while the page is hidden */
  hidden(): boolean;
  /** milliseconds since the page became visible again, or Infinity when it was never hidden */
  sinceBack(): number;
  /** called each time the page becomes visible again */
  onBack(f: () => void): void;
  stop(): void;
}

export function shownClock(doc: Doc | undefined = docOf()): ShownClock {
  const start = Date.now();
  let hiddenMs = 0, backAt = -Infinity, backs: (() => void)[] = [];
  let hiddenAt: number | undefined = doc?.visibilityState === 'hidden' ? start : undefined;
  const onVis = () => {
    if (doc?.visibilityState === 'hidden') { hiddenAt ??= Date.now(); return; }
    if (hiddenAt === undefined) return;
    hiddenMs += Date.now() - hiddenAt; hiddenAt = undefined; backAt = Date.now();
    for (const f of backs) f();
  };
  doc?.addEventListener?.('visibilitychange', onVis);
  return {
    shown: () => Date.now() - start - hiddenMs - (hiddenAt !== undefined ? Date.now() - hiddenAt : 0),
    hidden: () => hiddenAt !== undefined,
    sinceBack: () => Date.now() - backAt,
    onBack: (f) => { backs.push(f); },
    stop: () => { backs = []; doc?.removeEventListener?.('visibilitychange', onVis); },
  };
}

/** Like setTimeout(fire, ms), but only visible time counts, and never sooner than RETURN_GRACE_MS after the page came
 *  back. Returns a function that cancels it. Without a document (tests, workers) it is a plain timer. */
export function shownTimer(ms: number, fire: () => void, doc: Doc | undefined = docOf()): () => void {
  if (!doc?.addEventListener) { const t = setTimeout(fire, ms); return () => clearTimeout(t); }
  const c = shownClock(doc);
  let t: ReturnType<typeof setTimeout> | undefined, done = false;
  const stop = () => { done = true; clearTimeout(t); c.stop(); };
  const arm = () => {
    clearTimeout(t);
    if (done || c.hidden()) return; // waits for onBack
    const left = Math.max(ms - c.shown(), RETURN_GRACE_MS - c.sinceBack());
    if (left <= 0) { stop(); fire(); return; }
    t = setTimeout(arm, left);
  };
  c.onBack(arm);
  arm();
  return stop;
}

/** For loops that poll: true once `ms` of visible time has passed (and the grace after a return). */
export function shownDeadline(ms: number, doc: Doc | undefined = docOf()): { passed(): boolean; stop(): void } {
  const c = shownClock(doc);
  return { passed: () => !c.hidden() && c.shown() >= ms && c.sinceBack() >= RETURN_GRACE_MS, stop: c.stop };
}
