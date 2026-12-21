// U-autolock: a vault with a passkey or wallet lock can lock itself when r0 was not used for a while. A setting of this
// browser (never synced); off unless chosen. Time is compared by the clock, because a phone or a background tab stops
// timers: whoever comes back after an hour meets the lock, not the chat.
const KEY = 'r0-autolock';
export const LOCK_CHOICES = [0, 5, 15, 60] as const; // minutes; 0 = never
export function lockAfter(): number { try { const n = Number(localStorage.getItem(KEY)); return (LOCK_CHOICES as readonly number[]).includes(n) ? n : 0; } catch { return 0; } }
export function setLockAfter(n: number): void { try { n ? localStorage.setItem(KEY, String(n)) : localStorage.removeItem(KEY); } catch { /* storage blocked */ } }
export const lockLabel = (n: number): string => (n === 0 ? 'never' : n === 60 ? '1 hour' : `${n} min`);

export class IdleLock {
  private last: number;
  constructor(private o: { minutes: () => number; /** an answer is being written, or a message is not saved yet */ busy: () => boolean; lock: (minutes: number) => void; now?: () => number }) { this.last = this.now(); }
  private now() { return (this.o.now ?? Date.now)(); }
  /** Locks when the time is up. While busy it waits; the time stays up, so it locks as soon as that is over. */
  check(): boolean {
    const m = this.o.minutes();
    if (!m || this.now() - this.last < m * 60_000) return false;
    if (!this.o.busy()) this.o.lock(m);
    return true;
  }
  /** The person did something. Too late when the time was already up: the first touch after a pause must not extend it. */
  touch(): void { if (!this.check()) this.last = this.now(); }
}

let current: IdleLock | undefined;
/** Something is going on without a touch (an answer is read aloud). */
export function inUse(): void { current?.touch(); }

const EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchmove'] as const;
/** Watches this tab until the returned function is called. */
export function watchIdle(o: { busy: () => boolean; lock: (minutes: number) => void }): () => void {
  const w = current = new IdleLock({ minutes: lockAfter, ...o });
  const touch = () => w.touch(), check = () => { w.check(); };
  for (const e of EVENTS) addEventListener(e, touch, { capture: true, passive: true });
  for (const e of ['pageshow', 'focus']) addEventListener(e, check);
  document.addEventListener('visibilitychange', check);
  const t = setInterval(check, 10_000);
  return () => {
    clearInterval(t); if (current === w) current = undefined;
    for (const e of EVENTS) removeEventListener(e, touch, { capture: true });
    for (const e of ['pageshow', 'focus']) removeEventListener(e, check);
    document.removeEventListener('visibilitychange', check);
  };
}
