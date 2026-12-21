// Item 84: forward-secret answers on the relay layer (draft-schinazi-httpbis-ohttp-pfs-01).
import { describe, it, expect } from 'vitest';
import { CipherSuite, DhkemX25519HkdfSha256, HkdfSha256, Aes128Gcm } from '@hpke/core';
import {
  generateServerKey, generateXWingServerKey, encapsulateRequest, decapsulateRequest, pfsKeyPair, pfsHeaderValue,
  parsePfsHeader, parseKeyConfig, KEM_X25519, PFS_HEADER, PFS_CHUNKED_RES,
} from '../src/ohttp.ts';
import { KEM_XWING } from '../src/hpke.ts';
import { encodeRequest, decodeRequest } from '../src/bhttp.ts';
import { ohttpFetch, collect, relayView } from '../src/client.ts';
import { concat, enc, dec, bytesToHex } from '../src/bytes.ts';
import { handleOhttp, PfsKeyError } from '../../gateway/src/ohttpLayer.ts';

const ab = (u: Uint8Array) => u.slice().buffer as ArrayBuffer;

/** Seals three chunks and returns what a relay would record. */
async function exchange(kemId: number) {
  const sk = kemId === KEM_XWING ? generateXWingServerKey(2) : await generateServerKey(1);
  const pfs = pfsKeyPair(kemId);
  const breq = encodeRequest({ method: 'GET', scheme: 'https', authority: 'r0-gateway', path: '/config', headers: [[PFS_HEADER, pfsHeaderValue(pfs.pk)]], body: new Uint8Array() });
  const { encRequest, ctx } = await encapsulateRequest(sk.config, breq, { chunked: true, pfs });
  const srv = await decapsulateRequest(sk, encRequest, true);
  const hv = decodeRequest(srv.request).headers.find(([k]) => k === PFS_HEADER)![1];
  const s = await srv.pfsSealer(parsePfsHeader(hv, srv.kemId));
  const wire = [s.first, s.chunk(enc.encode('the ')), s.chunk(enc.encode('answer')), s.chunk(enc.encode('.'), true)];
  return { sk, pfs, encRequest, ctx, wire };
}

describe('ohttp-pfs', () => {
  for (const [name, kemId] of [['X25519', KEM_X25519], ['X-Wing', KEM_XWING]] as const) {
    it(`round-trips a forward-secret chunked answer (${name})`, async () => {
      const { ctx, wire, pfs } = await exchange(kemId);
      expect(wire[0].length).toBe(kemId === KEM_XWING ? 1120 : 32); // enc2 first, no response nonce
      const op = ctx.pfsOpener();
      const out = [...op.push(concat(...wire.slice(0, 3))), ...op.push(wire[3], true)].map((c) => dec.decode(c)).join('');
      expect(out).toBe('the answer.');
      expect(pfs.sk.every((b) => b === 0)).toBe(true); // the per-request key is wiped once the answer is set up
    });

    it(`a stolen gateway key does not open a recorded answer (${name})`, async () => {
      const { sk, encRequest, wire } = await exchange(kemId);
      // The thief has the gateway's secret key and the relay's recording: the request opens (first flight, as in
      // the draft), but neither the plain response keys nor anything derivable from the gateway key open the answer.
      const thief = await decapsulateRequest(sk, encRequest, true);
      expect(decodeRequest(thief.request).path).toBe('/config');
      const { ctx: plainCtx } = await encapsulateRequest(sk.config, new Uint8Array(1), { chunked: true });
      expect(() => plainCtx.chunkedOpener().push(concat(...wire), true)).toThrow();
      // Another fresh key of the same KEM cannot open it either.
      const other = pfsKeyPair(kemId);
      const { ctx: c2 } = await encapsulateRequest(sk.config, new Uint8Array(1), { chunked: true, pfs: other });
      expect(() => c2.pfsOpener().push(concat(...wire), true)).toThrow();
    });
  }

  it('matches an independent HPKE implementation (X25519 suite, info2 built from the draft text)', async () => {
    const cs = new CipherSuite({ kem: new DhkemX25519HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes128Gcm() });
    const gw = await cs.kem.generateKeyPair();
    const gwPk = new Uint8Array(await cs.kem.serializePublicKey(gw.publicKey));
    const cfg = parseKeyConfig(concat(Uint8Array.of(9, 0, 0x20), gwPk, Uint8Array.of(0, 4, 0, 1, 0, 1)));
    // The server side under test (r0's gateway code) with the gateway key from the other library.
    const sk = { keyId: 9, kemId: KEM_X25519, privateKey: gw.privateKey, publicKey: gwPk, config: new Uint8Array() };
    const client = await cs.kem.deriveKeyPair(ab(new Uint8Array(32).fill(7)));
    const pkC = new Uint8Array(await cs.kem.serializePublicKey(client.publicKey));
    const { encRequest } = await encapsulateRequest(cfg, enc.encode('q'), { chunked: true });
    const srv = await decapsulateRequest(sk, encRequest, true);
    const s = await srv.pfsSealer(pkC);
    const wire = [s.first, s.chunk(enc.encode('ab')), s.chunk(enc.encode('c'), true)];
    // Independent side: export req_secret from the request with the other library, build info2 by hand.
    const hdr = encRequest.slice(0, 7);
    const rc = await cs.createRecipientContext({ recipientKey: gw.privateKey, enc: ab(encRequest.slice(7, 39)), info: ab(concat(enc.encode('message/bhttp chunked request'), Uint8Array.of(0), hdr)) });
    const reqSecret = new Uint8Array(await rc.export(ab(enc.encode('OHTTP PFS Request Derivation')), 32));
    const info2 = concat(enc.encode('OHTTP PFS Response'), Uint8Array.of(0), Uint8Array.of(9, 0x00, 0x20, 0x00, 0x01, 0x00, 0x01), reqSecret);
    const rc2 = await cs.createRecipientContext({ recipientKey: client.privateKey, enc: ab(wire[0]), info: ab(info2) });
    expect(wire[1][0]).toBe(wire[1].length - 1); // varint length prefix
    const a = new Uint8Array(await rc2.open(ab(wire[1].slice(1))));
    expect(wire[2][0]).toBe(0); // final chunk: length 0, aad "final"
    const b = new Uint8Array(await rc2.open(ab(wire[2].slice(1)), ab(enc.encode('final'))));
    expect(dec.decode(a) + dec.decode(b)).toBe('abc');
  });

  it('review 85a: an unusable key is refused before any handler runs', async () => {
    const xk = await generateServerKey(1);
    const breq = encodeRequest({ method: 'GET', scheme: 'https', authority: 'r0-gateway', path: '/config', headers: [[PFS_HEADER, pfsHeaderValue(new Uint8Array(32))]], body: new Uint8Array() });
    const { encRequest } = await encapsulateRequest(xk.config, breq, { chunked: true });
    let called = 0;
    await expect(handleOhttp([xk], encRequest, async () => { called++; return { status: 200, body: 'x' }; })).rejects.toBeInstanceOf(PfsKeyError);
    expect(called).toBe(0);
  });

  it('parses only well-formed header values of the right length', () => {
    const k = pfsKeyPair(KEM_X25519);
    expect(bytesToHex(parsePfsHeader(pfsHeaderValue(k.pk), KEM_X25519))).toBe(bytesToHex(k.pk));
    expect(() => parsePfsHeader(pfsHeaderValue(k.pk), KEM_XWING)).toThrow(/length/);
    expect(() => parsePfsHeader(pfsHeaderValue(k.pk).slice(1), KEM_X25519)).toThrow(/malformed/);
    expect(() => parsePfsHeader(':!!:', KEM_X25519)).toThrow();
    expect(() => parsePfsHeader('', KEM_X25519)).toThrow();
  });

  it('client asks for it by default, gateway seals to it, and the client refuses an answer without it', async () => {
    const xk = generateXWingServerKey(2);
    let lastType = '';
    let strip = false;
    const fetchImpl = (async (_u: string, init: any) => {
      const blob = new Uint8Array(init.body);
      const { stream, pfs } = await handleOhttp([xk], blob, async (r) => ({ status: 200, headers: { 'content-type': 'text/plain' }, body: `pfs header passed on: ${PFS_HEADER in r.headers}` }));
      lastType = pfs && !strip ? PFS_CHUNKED_RES : 'message/ohttp-chunked-res';
      const it = stream[Symbol.asyncIterator]();
      return new Response(new ReadableStream({ async pull(c) { const n = await it.next(); if (n.done) c.close(); else c.enqueue(n.value); } }), { status: 200, headers: { 'content-type': lastType } });
    }) as unknown as typeof fetch;
    const o = { relayUrl: 'http://relay', gatewayKeyConfig: '', gatewayKeyConfigs: bytesToHex(concat(Uint8Array.of(xk.config.length >> 8, xk.config.length & 0xff), xk.config)), fetchImpl };
    const r = await ohttpFetch(o, 'GET', '/config');
    expect(lastType).toBe(PFS_CHUNKED_RES);
    expect(dec.decode(await collect(r.body))).toBe('pfs header passed on: false'); // stripped before the handler
    expect(relayView(r.wire!).pfs).toBe(true);
    // A gateway (or anything on the path) that labels the answer as plain OHTTP is refused before reading.
    strip = true;
    await expect(ohttpFetch(o, 'GET', '/config')).rejects.toThrow(/forward secrecy/);
    // Opting out still works (older behaviour).
    strip = false;
    const r2 = await ohttpFetch({ ...o, pfs: false }, 'GET', '/config');
    expect(lastType).toBe('message/ohttp-chunked-res');
    expect(relayView(r2.wire!).pfs).toBeUndefined();
  });
});
