// U-speed: a message should not wait for the hardware check. A check is reused for 10 minutes (CHECK_MAX_AGE_MS);
// after that the next message waited for a full new one (2 to 11 s on a phone, measured in research/u-speed.md).
// While r0 is in use, the check of the model a message would go to is renewed shortly before it runs out, when r0
// comes back to the front (a phone reopening it), and when the user touches the page. Nothing is skipped or weakened:
// a renewal is the same full check with a new nonce, and a message still uses only a check under 10 minutes old.
// No renewals while the tab is hidden, offline, in strict mode (it checks again for every message anyway), while an
// answer is being written, or when nobody touched r0 for 30 minutes (the next touch renews it).

export interface WarmOpts {
  /** The model a message would go to now (undefined: nothing to check, e.g. a Shielded model). */
  model: () => string | undefined;
  /** Starts a renewal if one is due (verify.ts renewCheck); undefined when none is needed. */
  renew: (model: string) => Promise<unknown> | undefined;
  /** A renewal finished (to show its result). */
  done?: (model: string, result: unknown) => void;
  /** True while renewals must wait (an answer is being written, strict mode). */
  hold?: () => boolean;
  periodMs?: number;
  idleMs?: number;
  now?: () => number;
}

export const WARM_PERIOD_MS = 60_000;
export const WARM_IDLE_MS = 30 * 60_000;

export function keepWarm(o: WarmOpts): () => void {
  const now = o.now ?? Date.now, idle = o.idleMs ?? WARM_IDLE_MS;
  let used = now();
  const tick = () => {
    if (document.visibilityState !== 'visible' || navigator.onLine === false || o.hold?.()) return;
    if (now() - used > idle) return;
    const m = o.model();
    if (!m) return;
    const p = o.renew(m);
    if (p) void p.then((r) => o.done?.(m, r), () => {});
  };
  const touch = () => { used = now(); tick(); };
  const shown = () => { if (document.visibilityState === 'visible') touch(); };
  const t = setInterval(tick, o.periodMs ?? WARM_PERIOD_MS);
  document.addEventListener('visibilitychange', shown);
  addEventListener('pageshow', shown);
  addEventListener('focus', touch);
  addEventListener('pointerdown', touch, { passive: true });
  addEventListener('keydown', touch);
  return () => {
    clearInterval(t);
    document.removeEventListener('visibilitychange', shown);
    removeEventListener('pageshow', shown);
    removeEventListener('focus', touch);
    removeEventListener('pointerdown', touch);
    removeEventListener('keydown', touch);
  };
}
