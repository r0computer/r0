// U-safari: the app fills ReadableStream async iteration only where the browser lacks it (WebKit).
import { describe, it, expect } from 'vitest';

describe('streamIter fill', () => {
  it('adds a working async iterator when missing, and cancels on early exit', async () => {
    const proto = ReadableStream.prototype as any;
    const saved = { it: proto[Symbol.asyncIterator], values: proto.values };
    delete proto[Symbol.asyncIterator]; delete proto.values;
    try {
      await import('../src/streamIter.ts');
      expect(typeof proto[Symbol.asyncIterator]).toBe('function');
      const got: number[] = [];
      for await (const c of new Blob([new Uint8Array([7, 8, 9])]).stream() as any) got.push(...c);
      expect(got).toEqual([7, 8, 9]);
      let cancelled = false;
      const rs = new ReadableStream({ pull(c) { c.enqueue(new Uint8Array([1])); }, cancel() { cancelled = true; } });
      for await (const _ of rs as any) break;
      expect(cancelled).toBe(true);
      expect(rs.locked).toBe(false);
    } finally { proto[Symbol.asyncIterator] = saved.it; proto.values = saved.values; }
  });
});
