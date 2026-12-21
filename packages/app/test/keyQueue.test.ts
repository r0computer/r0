import { describe, it, expect, vi } from 'vitest';
import { oneAtATime } from '../src/lib/keyQueue.ts';

const tick = () => new Promise((r) => setTimeout(r, 1));

describe('one update at a time per key', () => {
  it('read, change, write never interleaves for one key, and no write is lost', async () => {
    let stored: Record<string, number> = {};
    const add = (k: string) => oneAtATime('book', async () => {
      const old = { ...stored }; await tick(); // read
      old[k] = (old[k] ?? 0) + 1; await tick(); // change
      stored = old; // write
    });
    await Promise.all(['a', 'b', 'a', 'c', 'b', 'a'].map(add));
    expect(stored).toEqual({ a: 3, b: 2, c: 1 });
  });

  it('runs in call order, keeps going after a failure, and different keys do not wait on each other', async () => {
    const order: string[] = [];
    const slow = oneAtATime('x', async () => { await tick(); await tick(); order.push('x1'); });
    const bad = oneAtATime('x', async () => { order.push('x2'); throw new Error('boom'); });
    const after = oneAtATime('x', async () => { order.push('x3'); return 7; });
    const other = oneAtATime('y', async () => { order.push('y1'); });
    await expect(bad).rejects.toThrow('boom');
    expect(await after).toBe(7);
    await slow; await other;
    expect(order.indexOf('y1')).toBeLessThan(order.indexOf('x1'));
    expect(order.filter((o) => o[0] === 'x')).toEqual(['x1', 'x2', 'x3']);
  });

  it('holds a Web Lock named after the key when the browser has them', async () => {
    const request = vi.fn((name: string, job: () => Promise<unknown>) => job());
    vi.stubGlobal('navigator', { locks: { request } });
    try { expect(await oneAtATime('vault:seen', async () => 'ok')).toBe('ok'); } finally { vi.unstubAllGlobals(); }
    expect(request).toHaveBeenCalledWith('r0:vault:seen', expect.any(Function));
  });
});
