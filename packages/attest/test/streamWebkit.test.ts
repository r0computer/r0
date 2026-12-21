// U-safari: WebKit has no async iterator on ReadableStream. r0's own stream readers must work without it.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { gzipSync } from 'node:zlib';
import { gunzip, gzip, streamChunks } from '../src/client.ts';

const proto = ReadableStream.prototype as any;
const saved = { it: proto[Symbol.asyncIterator], values: proto.values };

describe('stream reading without ReadableStream async iteration (WebKit)', () => {
  beforeAll(() => { delete proto[Symbol.asyncIterator]; delete proto.values; });
  afterAll(() => { proto[Symbol.asyncIterator] = saved.it; proto.values = saved.values; });

  it('the simulated WebKit gap is real: for await over a stream throws', async () => {
    const rs = new Blob([new Uint8Array([1])]).stream();
    await expect((async () => { for await (const _ of rs as any) { /* */ } })()).rejects.toThrow(TypeError);
  });
  it('gunzip and gzip round-trip', async () => {
    const data = new TextEncoder().encode('attestation '.repeat(5000));
    expect(await gunzip(new Uint8Array(gzipSync(data)))).toEqual(data);
    expect(await gunzip(await gzip(data))).toEqual(data);
  });
  it('gunzip still refuses output beyond the cap', async () => {
    await expect(gunzip(new Uint8Array(gzipSync(new Uint8Array(100_000))), 1000)).rejects.toThrow('expands too far');
  });
  it('streamChunks yields every chunk in order', async () => {
    const rs = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([1, 2])); c.enqueue(new Uint8Array([3])); c.close(); } });
    const got: number[] = [];
    for await (const c of streamChunks(rs)) got.push(...c);
    expect(got).toEqual([1, 2, 3]);
  });
});
