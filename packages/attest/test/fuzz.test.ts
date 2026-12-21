// Mutation fuzzing of every parser that reads bytes from the network or from files.
// Invariants: a malformed input ends in an Error (never a hang, a non-Error throw or a silent acceptance of tampered
// signed data). Seeded, so failures reproduce: FUZZ_SEED=<n> FUZZ_ITERS=<n> npx vitest run packages/attest/test/fuzz.test.ts
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { encodeRequest, encodeResponse, decodeRequest, decodeResponse, StreamResponseDecoder, encodeStreamHead, encodeStreamChunk, encodeStreamEnd } from '../src/bhttp.ts';
import { generateServerKey, generateXWingServerKey, encapsulateRequest, decapsulateRequest, parseKeyConfig, parseKeyConfigList, serializeKeyConfigList } from '../src/ohttp.ts';
import { sealRequest, openRequest, responseSealer, FrameReader, EhbpError } from '../src/ehbp.ts';
import { xwing, KEM_XWING } from '../src/hpke.ts';
import { parseTdxQuote } from '../src/tdx.ts';
import { parseCert, readTlv, children } from '../src/der.ts';
import { hexToBytes, bytesToHex, randomBytes, enc } from '../src/bytes.ts';

const ITERS = Number(process.env.FUZZ_ITERS ?? 300);
const SEED = Number(process.env.FUZZ_SEED ?? 20261219);

/** mulberry32: small seeded PRNG. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (n: number) => Math.floor(next() * n);
  return { next, int };
}
const INTERESTING = [0x00, 0x01, 0x3f, 0x40, 0x7f, 0x80, 0xbf, 0xc0, 0xfe, 0xff];
/** One to four mutations: bit flip, byte set, interesting byte, truncate, extend, duplicate a slice, delete a slice. */
export function mutate(b: Uint8Array, r: ReturnType<typeof rng>): Uint8Array {
  let x = b.slice();
  for (let k = 0, n = 1 + r.int(4); k < n; k++) {
    const op = r.int(7);
    const i = x.length ? r.int(x.length) : 0;
    if (op === 0 && x.length) x[i] ^= 1 << r.int(8);
    else if (op === 1 && x.length) x[i] = r.int(256);
    else if (op === 2 && x.length) x[i] = INTERESTING[r.int(INTERESTING.length)];
    else if (op === 3) x = x.slice(0, i);
    else if (op === 4) { const add = new Uint8Array(1 + r.int(64)); for (let j = 0; j < add.length; j++) add[j] = r.int(256); x = new Uint8Array([...x.slice(0, i), ...add, ...x.slice(i)]); }
    else if (op === 5 && x.length) { const j = Math.min(x.length, i + 1 + r.int(32)); x = new Uint8Array([...x.slice(0, j), ...x.slice(i, j), ...x.slice(j)]); }
    else if (op === 6 && x.length) { const j = Math.min(x.length, i + 1 + r.int(32)); x = new Uint8Array([...x.slice(0, i), ...x.slice(j)]); }
  }
  return x;
}
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);
/** Runs f; it may return or throw an Error, but not throw anything else or take too long. */
async function survives(f: () => unknown, ms = 2000): Promise<'ok' | 'error'> {
  const t = performance.now();
  let res: 'ok' | 'error' = 'ok';
  try { await f(); } catch (e) { if (!(e instanceof Error)) throw new Error('threw a non-Error: ' + String(e)); res = 'error'; }
  const dt = performance.now() - t;
  if (dt > ms) throw new Error(`took ${Math.round(dt)} ms`);
  return res;
}

describe(`fuzz (seed ${SEED}, ${ITERS} iterations per target)`, () => {
  it('binary HTTP request/response decoding', async () => {
    const r = rng(SEED);
    const req = encodeRequest({ method: 'POST', scheme: 'https', authority: 'r0', path: '/v1/chat', headers: [['content-type', 'application/json'], ['x-r0-credits', 'abc']], body: enc.encode('{"a":1}') });
    const res = encodeResponse({ status: 200, headers: [['content-type', 'text/event-stream']], body: enc.encode('data: x\n\n') });
    for (let i = 0; i < ITERS; i++) {
      await survives(() => decodeRequest(mutate(req, r)));
      await survives(() => decodeResponse(mutate(res, r)));
    }
  });

  it('binary HTTP streaming decoder, random splits', async () => {
    const r = rng(SEED + 1);
    const whole = new Uint8Array([...encodeStreamHead(200, [['a', 'b']]), ...encodeStreamChunk(enc.encode('hello')), ...encodeStreamChunk(enc.encode('world')), ...encodeStreamEnd()]);
    for (let i = 0; i < ITERS; i++) {
      const m = i % 5 === 0 ? whole : mutate(whole, r);
      await survives(() => {
        const d = new StreamResponseDecoder();
        const parts: Uint8Array[] = [];
        for (let o = 0; o < m.length;) { const n = 1 + r.int(8); parts.push(...d.push(m.subarray(o, o + n))); o += n; }
        if (m === whole) expect(new TextDecoder().decode(new Uint8Array(parts.flatMap((p) => [...p])))).toBe('helloworld');
      });
    }
  });

  it('OHTTP key configs', async () => {
    const r = rng(SEED + 2);
    const a = await generateServerKey(1), b = generateXWingServerKey(2, randomBytes(32));
    const list = serializeKeyConfigList([a.config, b.config]);
    for (let i = 0; i < ITERS; i++) {
      await survives(() => parseKeyConfig(mutate(a.config, r)));
      await survives(() => parseKeyConfigList(mutate(list, r)));
    }
  });

  it('OHTTP request decapsulation: any change is rejected (X25519 and X-Wing, normal and chunked)', async () => {
    const r = rng(SEED + 3);
    const keys = [await generateServerKey(1), generateXWingServerKey(2, randomBytes(32))];
    const n = Math.max(20, ITERS / 5);
    for (const k of keys) for (const chunked of [false, true]) {
      const { encRequest } = await encapsulateRequest(k.config, enc.encode('GET /config'), { chunked });
      for (let i = 0; i < n; i++) {
        const m = mutate(encRequest, r);
        if (same(m, encRequest)) continue;
        const out = await survives(() => decapsulateRequest(keys, m, chunked).then((ctx) => {
          // A chunked request may legitimately still open if only trailing bytes after the final chunk changed;
          // the plaintext must then be unchanged.
          if (!chunked) throw new Error('tampered OHTTP request accepted');
          expect(new TextDecoder().decode(ctx.request)).toBe('GET /config');
        }));
        if (!chunked) expect(out).toBe('error');
      }
    }
  });

  it('EHBP: frames, sealed request bodies and encapsulated keys', async () => {
    const r = rng(SEED + 4);
    const kp = xwing.keypair!(randomBytes(32));
    const sealed = sealRequest(KEM_XWING, kp.pk, enc.encode('{"messages":[]}'));
    const n = Math.max(20, ITERS / 5);
    for (let i = 0; i < n; i++) {
      // EHBP frames carry no end marker: dropping whole trailing frames or adding empty frames still opens, but only
      // ever to a prefix of what was sealed (the app layer detects a cut-off answer: sealedChat needs [DONE]).
      const body = mutate(sealed.body, r);
      let forgedReq = false;
      if (!same(body, sealed.body)) await survives(() => {
        const pt = openRequest(KEM_XWING, kp.sk, sealed.encHex, body).plaintext;
        if (!same(pt, enc.encode('{"messages":[]}').slice(0, pt.length))) forgedReq = true;
      });
      expect(forgedReq).toBe(false);
      const encHex = bytesToHex(mutate(hexToBytes(sealed.encHex), r));
      if (encHex !== sealed.encHex) expect(await survives(() => openRequest(KEM_XWING, kp.sk, encHex, sealed.body))).toBe('error');
      await survives(() => { const fr = new FrameReader(); fr.push(mutate(sealed.body, r)); fr.finish(); });
    }
    // a response frame header claiming 4 GiB is refused at once, not buffered
    expect(() => new FrameReader().push(Uint8Array.of(0xff, 0xff, 0xff, 0xff, 1))).toThrow(EhbpError);
    // response opener: a changed frame fails and the stream stays failed
    const opened = openRequest(KEM_XWING, kp.sk, sealed.encHex, sealed.body);
    const s = responseSealer(opened);
    const frame = s.seal(enc.encode('answer'));
    for (let i = 0; i < n; i++) {
      const m = mutate(frame, r);
      if (same(m, frame)) continue;
      const o = sealed.responseOpener(s.nonceHex);
      let forged = false;
      await survives(() => { for (const pt of o.push(m, true)) if (!same(pt, enc.encode('answer'))) forged = true; });
      expect(forged).toBe(false);
    }
  });

  const report = JSON.parse(fs.readFileSync(new URL('./fixtures/near-qwen3.8-27b-ed25519.json', import.meta.url), 'utf8'));
  const quote = hexToBytes(report.model_attestations[0].intel_quote);

  it('TDX quote parser', async () => {
    const r = rng(SEED + 5);
    for (let i = 0; i < ITERS; i++) await survives(() => parseTdxQuote(mutate(quote, r)));
  });

  it('X.509 / DER parser (certificates from the real quote)', async () => {
    const r = rng(SEED + 6);
    const pems = new TextDecoder('latin1').decode(quote).match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [];
    expect(pems.length).toBeGreaterThanOrEqual(2);
    const ders = pems.map((p) => Uint8Array.from(atob(p.replace(/-----[A-Z ]+-----|\s/g, '')), (c) => c.charCodeAt(0)));
    for (const d of ders) expect(() => parseCert(d)).not.toThrow();
    for (let i = 0; i < ITERS; i++) {
      const m = mutate(ders[i % ders.length], r);
      await survives(() => { parseCert(m); const t = readTlv(m, 0); children(m, t); });
    }
  });
});
