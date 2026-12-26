import { describe, it, expect } from 'vitest';
import { watchFunds, WATCH_MS, EVERY_MS } from '../src/lib/fundsWatch.ts';

function env() {
  let now = 0; const ticks = new Set<() => void>(), ls = new Set<() => void>();
  const doc = { visibilityState: 'visible', addEventListener: (_: string, f: () => void) => ls.add(f), removeEventListener: (_: string, f: () => void) => ls.delete(f) };
  const clock = { now: () => now, every: (f: () => void) => { ticks.add(f); return () => ticks.delete(f); } };
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return { doc, clock, ls, ticks, step: async (ms = EVERY_MS) => { now += ms; ticks.forEach((f) => f()); await flush(); }, back: async () => { doc.visibilityState = 'visible'; ls.forEach((f) => f()); await flush(); } };
}

describe('NIGHT-2p: r0 watches for test USDC on its way', () => {
  it('reads again on return and every 15 s, and stops when the balance went up', async () => {
    const e = env(), seen: [string, boolean][] = []; let bal = '0', reads = 0;
    watchFunds(async () => { reads++; return bal; }, '0', (v, up) => seen.push([v, up]), e.doc, e.clock);
    e.doc.visibilityState = 'hidden'; await e.step(); expect(reads).toBe(0); // nothing while away
    await e.back(); expect(seen).toEqual([['0', false]]);
    bal = '10'; await e.step(); expect(seen.at(-1)).toEqual(['10', true]);
    await e.step(); await e.back(); expect(reads).toBe(2); expect(e.ticks.size + e.ls.size).toBe(0);
  });
  it('without a known balance the first read is the start; failed reads try again; 3 minutes at most', async () => {
    const e = env(), seen: [string, boolean][] = []; let n = 0;
    watchFunds(async () => { n++; if (n === 2) throw new Error('node down'); return n < 4 ? '5' : '7.5'; }, undefined, (v, up) => seen.push([v, up]), e.doc, e.clock);
    await e.step(); await e.step(); await e.step(); await e.step();
    expect(seen).toEqual([['5', false], ['5', false], ['7.5', true]]);
    const f = env(); let r = 0;
    watchFunds(async () => { r++; return '1'; }, '1', () => {}, f.doc, f.clock);
    await f.step(WATCH_MS + 1); expect(r).toBe(0); expect(f.ticks.size).toBe(0);
  });
  it('stopping (the sheet closed) ends it', async () => {
    const e = env(); let r = 0;
    const stop = watchFunds(async () => { r++; return '0'; }, '0', () => {}, e.doc, e.clock);
    stop(); await e.step(); await e.back(); expect(r).toBe(0);
  });
});
