// BOX-base: let a visitor watch a fresh receipt land on Base. A receipt usually goes on Base within a minute
// (ANCHOR-1min), so a page that shows "not yet" looks again by itself: every 10 seconds, only while the tab is visible,
// at most 60 times (10 minutes of looking). What it reads is the same for every visitor (r0's public list of batches, or
// the black box's public state), so looking again tells r0 nothing about which receipt is watched.
import { nextRound } from './anchorRound.ts';

export const WATCH_EVERY_MS = 10_000;
export const WATCH_MAX_POLLS = 60;

export interface WatchOpts<T> {
  /** One look; may throw (counted as a look, the watch goes on). */
  poll: () => Promise<T>;
  /** True when there is nothing more to wait for. */
  done: (x: T) => boolean;
  /** Every result, also the first. */
  onResult: (x: T) => void;
  /** Called once when the looks are used up without `done`. */
  onExpire: () => void;
  everyMs?: number;
  maxPolls?: number;
  /** Is the page visible now (document.visibilityState)? */
  visible?: () => boolean;
  /** Calls back when visibility changes; returns the unsubscribe function. */
  onVisibility?: (cb: () => void) => () => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

/** Looks now, then again every `everyMs` while visible, until `done` or `maxPolls` looks. */
export function watchUntil<T>(o: WatchOpts<T>): { stop: () => void; looks: () => number } {
  const every = o.everyMs ?? WATCH_EVERY_MS, max = o.maxPolls ?? WATCH_MAX_POLLS;
  const visible = o.visible ?? (() => true);
  const setT = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms)), clearT = o.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let n = 0, stopped = false, timer: unknown, waitingForVisible = false, busy = false;
  const off = o.onVisibility?.(() => { if (waitingForVisible && visible() && !stopped) { waitingForVisible = false; void look(); } }) ?? (() => {});
  const stop = () => { stopped = true; if (timer !== undefined) clearT(timer); timer = undefined; off(); };
  const next = () => {
    if (stopped) return;
    if (n >= max) { stop(); o.onExpire(); return; }
    timer = setT(() => { timer = undefined; if (stopped) return; if (!visible()) { waitingForVisible = true; return; } void look(); }, every);
  };
  async function look() {
    if (busy || stopped) return;
    busy = true; n++;
    let x: T | undefined, ok = false;
    try { x = await o.poll(); ok = true; } catch { /* a failed look counts; the next one may work */ }
    busy = false;
    if (stopped) return;
    if (ok) { o.onResult(x as T); if (o.done(x as T)) { stop(); return; } }
    next();
  }
  void look();
  return { stop, looks: () => n };
}

const hhmm = (t: number) => new Date(t).toISOString().slice(11, 16) + ' UTC';

/** The words while a receipt waits: the heading and the "On Base" row, from the list's next round and interval. */
export function waitingWords(list: { nextAt: number; every?: number } | undefined, now: number): { heading: string; onBase: string; minutes: number } {
  const at = list ? nextRound(list, now) : now + 60_000;
  // A round that is due or running now: its transaction usually lands well within the minute.
  const minutes = Math.max(1, Math.ceil((at - now) / 60_000));
  return {
    heading: minutes <= 1 ? 'Going on Base in about a minute' : `Going on Base in about ${minutes} min`,
    onBase: at <= now ? 'Not yet: the round that stores it is going on now.' : `Not yet: the next round is at about ${hhmm(at)}.`,
    minutes,
  };
}
