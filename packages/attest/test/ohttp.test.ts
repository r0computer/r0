import { describe, it, expect } from 'vitest';
import { generateServerKey, encapsulateRequest, decapsulateRequest, parseKeyConfig, AEAD_CHACHA20 } from '../src/ohttp.ts';
import { encodeRequest, decodeRequest, encodeResponse, decodeResponse } from '../src/bhttp.ts';
import { enc, dec, hexToBytes } from '../src/bytes.ts';

describe('ohttp + bhttp', () => {
  it('parses the real NEAR key config', () => {
    const kc = parseKeyConfig(hexToBytes('01002090058c10392d01f8ab34b923a16eb8f6b00a85fa54056d838770a1b8bdee2c4c00080001000100010003'));
    expect(kc.keyId).toBe(1);
    expect(kc.suites).toEqual([{ kdfId: 1, aeadId: 1 }, { kdfId: 1, aeadId: 3 }]);
  });
  for (const aead of [1, AEAD_CHACHA20]) {
    it(`round-trips a request/response (aead ${aead})`, async () => {
      const sk = await generateServerKey(7);
      const req = encodeRequest({ method: 'POST', scheme: 'https', authority: 'enclave', path: '/v1/chat/completions', headers: [['content-type', 'application/json']], body: enc.encode('{"secret":"hello"}') });
      const { encRequest, ctx } = await encapsulateRequest(sk.config, req, { preferAead: aead });
      expect(dec.decode(encRequest).includes('secret')).toBe(false);
      const srv = await decapsulateRequest(sk, encRequest);
      const r = decodeRequest(srv.request);
      expect(r.path).toBe('/v1/chat/completions');
      expect(dec.decode(r.body)).toBe('{"secret":"hello"}');
      const res = await srv.sealResponse(encodeResponse({ status: 200, headers: [['x', 'y']], body: enc.encode('answer') }));
      const out = decodeResponse(await ctx.open(res));
      expect(out.status).toBe(200);
      expect(dec.decode(out.body)).toBe('answer');
    });
  }
  it('chunked responses stream and detect truncation', async () => {
    const sk = await generateServerKey(1);
    const { encRequest, ctx } = await encapsulateRequest(sk.config, enc.encode('q'), { chunked: true });
    const srv = await decapsulateRequest(sk, encRequest, true);
    expect(dec.decode(srv.request)).toBe('q');
    const s = await srv.chunkedSealer();
    const wire = [s.first, s.chunk(enc.encode('a')), s.chunk(enc.encode('bc')), s.chunk(enc.encode('!'), true)];
    const op = ctx.chunkedOpener();
    const got: string[] = [];
    for (const w of wire.slice(0, 3)) for (const c of op.push(w)) got.push(dec.decode(c));
    for (const c of op.push(wire[3], true)) got.push(dec.decode(c));
    expect(got.join('')).toBe('abc!');
    const op2 = ctx.chunkedOpener();
    op2.push(wire[0]); op2.push(wire[1]);
    expect(() => op2.push(new Uint8Array(), true)).toThrow();
  });
  it('rejects tampered ciphertext', async () => {
    const sk = await generateServerKey(1);
    const { encRequest } = await encapsulateRequest(sk.config, enc.encode('x'));
    encRequest[encRequest.length - 1] ^= 1;
    await expect(decapsulateRequest(sk, encRequest)).rejects.toThrow();
  });
});

import { encodeStreamHead, encodeStreamChunk, encodeStreamEnd, StreamResponseDecoder } from '../src/bhttp.ts';
describe('bhttp streaming', () => {
  it('decodes byte-by-byte', () => {
    const wire = new Uint8Array([...encodeStreamHead(200, [['content-type', 'text/event-stream']]), ...encodeStreamChunk(enc.encode('data: a\n\n')), ...encodeStreamChunk(enc.encode('data: b\n\n')), ...encodeStreamEnd()]);
    const d = new StreamResponseDecoder();
    let s = '';
    for (const b of wire) for (const c of d.push(Uint8Array.of(b))) s += dec.decode(c);
    expect(d.status).toBe(200);
    expect(d.headers[0][1]).toBe('text/event-stream');
    expect(s).toBe('data: a\n\ndata: b\n\n');
    expect(d.done).toBe(true);
  });
});

describe('ohttp with hybrid post-quantum keys (X-Wing)', async () => {
  const { generateXWingServerKey, serializeKeyConfigList, parseKeyConfigList, pickKeyConfig, KEM_XWING } = await import('../src/ohttp.ts');
  it('key config lists: X-Wing is preferred, unknown KEMs are skipped', async () => {
    const classic = await generateServerKey(1), pq = generateXWingServerKey(2);
    const unknown = Uint8Array.of(9, 0x12, 0x34, 0, 0); // KEM 0x1234, no key
    const list = parseKeyConfigList(serializeKeyConfigList([classic.config, unknown, pq.config]));
    expect(list.map((k) => k.kemId)).toEqual([0x0020, KEM_XWING]);
    expect(pickKeyConfig(list).keyId).toBe(2);
    expect(pickKeyConfig(list.slice(0, 1)).keyId).toBe(1);
    expect(() => parseKeyConfigList(Uint8Array.of(0, 9, 1))).toThrow(/malformed/);
    expect(parseKeyConfig(pq.config).publicKey.length).toBe(1216);
  });
  it('a chunked request/response works over X-Wing, and the server picks the key from the header', async () => {
    const keys = [await generateServerKey(1), generateXWingServerKey(2)];
    for (const k of keys) {
      const { encRequest, ctx } = await encapsulateRequest(k.config, enc.encode('pq?'), { chunked: true });
      expect(encRequest.length).toBeGreaterThan(k.kemId === KEM_XWING ? 1120 : 32);
      const srv = await decapsulateRequest(keys, encRequest, true);
      expect(dec.decode(srv.request)).toBe('pq?');
      const s = await srv.chunkedSealer();
      const op = ctx.chunkedOpener();
      const got = [...op.push(s.first), ...op.push(s.chunk(enc.encode('yes'))), ...op.push(s.chunk(enc.encode('!'), true), true)];
      expect(got.map((g) => dec.decode(g)).join('')).toBe('yes!');
    }
  });
  it('rejects a request for a key the server does not have', async () => {
    const pq = generateXWingServerKey(2), other = generateXWingServerKey(3);
    const { encRequest } = await encapsulateRequest(other.config, enc.encode('x'), { chunked: true });
    await expect(decapsulateRequest([pq], encRequest, true)).rejects.toThrow(/unknown key/);
  });
});
