// Item 57: relay requests are padded to size buckets (RFC 9292 section 3.8 padding), so the relay, which also
// sees the user's IP address, learns only a coarse size class.
import { describe, it, expect } from 'vitest';
import { encodeRequest, decodeRequest, sizeBucket, padToBucket } from '../src/bhttp.ts';
import { enc } from '../src/bytes.ts';

const req = (body: string) => encodeRequest({ method: 'POST', scheme: 'https', authority: 'r0-gateway', path: '/v1/chat', headers: [['x-r0-model', 'm']], body: enc.encode(body) });

describe('size buckets', () => {
  it('powers of two from 1 KiB to 1 MiB, then 128 KiB steps, never above the limit', () => {
    expect([1, 1024, 1025, 3000, 70_000, 1 << 20].map((n) => sizeBucket(n))).toEqual([1024, 1024, 2048, 4096, 131072, 1 << 20]);
    expect(sizeBucket((1 << 20) + 1)).toBe((1 << 20) + (1 << 17));
    expect(sizeBucket(1_450_000)).toBe(1_500_000); // the next step (1,572,864) would be over the gateway's limit
    expect(sizeBucket(1_600_000)).toBe(1_600_000); // already over: not padded (the gateway refuses it anyway)
  });

  it('padded requests decode to the same request; different short messages get the same size', () => {
    const a = req('hi'), b = req('a somewhat longer message with more words in it');
    expect(padToBucket(a).length).toBe(1024);
    expect(padToBucket(b).length).toBe(padToBucket(a).length);
    expect(decodeRequest(padToBucket(b))).toEqual(decodeRequest(b));
    expect(new TextDecoder().decode(decodeRequest(padToBucket(b)).body)).toBe('a somewhat longer message with more words in it');
  });

  it('unpadded requests from older apps still decode; padding must be zeros', () => {
    expect(decodeRequest(req('x')).path).toBe('/v1/chat');
    const p = padToBucket(req('x'));
    p[p.length - 1] = 1;
    expect(() => decodeRequest(p)).toThrow('bhttp: bad padding');
  });
});
