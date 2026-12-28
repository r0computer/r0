// BOX-base: the watcher behind "Going on Base in about a minute" (proof.r0.computer/check and the black box page).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { watchUntil, waitingWords, WATCH_EVERY_MS, WATCH_MAX_POLLS } from '../src/anchorWatch.ts';
import { nextRound } from '../src/anchorCheck.ts';
import { nextRound as nextRoundCopy } from '../src/anchorRound.ts';

afterEach(() => { vi.useRealTimers(); });

describe('watchUntil', () => {
  it('looks now and every 10 s until done, then stops', async () => {
    vi.useFakeTimers();
    let n = 0; const seen: number[] = [];
    watchUntil({ poll: async () => ++n, done: (x) => x === 4, onResult: (x) => seen.push(x), onExpire: () => { throw new Error('no'); } });
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual([1]);
    await vi.advanceTimersByTimeAsync(WATCH_EVERY_MS * 10);
    expect(seen).toEqual([1, 2, 3, 4]);
  });
  it('at most 60 looks (10 minutes), then says so once', async () => {
    vi.useFakeTimers();
    let n = 0, expired = 0;
    watchUntil({ poll: async () => ++n, done: () => false, onResult: () => {}, onExpire: () => expired++ });
    await vi.advanceTimersByTimeAsync(WATCH_EVERY_MS * 100);
    expect(n).toBe(WATCH_MAX_POLLS); expect(expired).toBe(1);
  });
  it('a failed look counts and the watch goes on', async () => {
    vi.useFakeTimers();
    let n = 0; const seen: number[] = [];
    watchUntil({ poll: async () => { n++; if (n === 2) throw new Error('node down'); return n; }, done: (x) => x === 3, onResult: (x) => seen.push(x), onExpire: () => {} });
    await vi.advanceTimersByTimeAsync(WATCH_EVERY_MS * 5);
    expect(seen).toEqual([1, 3]);
  });
  it('a hidden tab does not look; it looks again once it is shown', async () => {
    vi.useFakeTimers();
    let visible = true, cb = () => {}, n = 0;
    watchUntil({ poll: async () => ++n, done: () => false, onResult: () => {}, onExpire: () => {}, visible: () => visible, onVisibility: (f) => { cb = f; return () => {}; } });
    await vi.advanceTimersByTimeAsync(0); expect(n).toBe(1);
    visible = false;
    await vi.advanceTimersByTimeAsync(WATCH_EVERY_MS * 30); expect(n).toBe(1);
    visible = true; cb();
    await vi.advanceTimersByTimeAsync(0); expect(n).toBe(2);
  });
  it('stop() ends it', async () => {
    vi.useFakeTimers();
    let n = 0;
    const w = watchUntil({ poll: async () => ++n, done: () => false, onResult: () => {}, onExpire: () => {} });
    await vi.advanceTimersByTimeAsync(0); w.stop();
    await vi.advanceTimersByTimeAsync(WATCH_EVERY_MS * 10); expect(n).toBe(1);
  });
});

describe('the words while it waits', () => {
  const now = Date.parse('2026-12-28T10:00:20Z');
  it('a minute, the real wait when it is longer, and a round going on now', () => {
    expect(waitingWords({ nextAt: now + 40_000, every: 60_000 }, now)).toMatchObject({ heading: 'Going on Base in about a minute', onBase: 'Not yet: the next round is at about 10:01 UTC.' });
    expect(waitingWords({ nextAt: now + 9 * 60_000, every: 600_000 }, now).heading).toBe('Going on Base in about 9 min');
    expect(waitingWords({ nextAt: now - 5 * 60_000, every: 3600_000 }, now).heading).toBe('Going on Base in about 55 min');
    expect(waitingWords({ nextAt: now }, now).onBase).toBe('Not yet: the round that stores it is going on now.');
    expect(nextRound({ nextAt: now - 61_000, every: 60_000 }, now)).toBe(now + 59_000);
  });
  it('the copy without imports gives the same next round', () => {
    for (const l of [{ nextAt: now + 5 }, { nextAt: now - 5 }, { nextAt: now - 61_000, every: 60_000 }, { nextAt: now - 7_200_000, every: 3600_000 }, { nextAt: now - 1, every: 10 }, { nextAt: 60_000, every: 60_000 }])
      expect(nextRoundCopy(l, now)).toBe(nextRound(l as any, now));
  });
});
