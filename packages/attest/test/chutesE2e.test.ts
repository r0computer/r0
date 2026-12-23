// P6c: the Chutes e2e v1 encryption against the provider's known-answer vectors (MIT, fixtures/chutes/LICENSE), plus
// round trips and the stream rules r0 adds (no repeats, sealed end, finish reasons).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { ml_kem768 } from '@r0computer/post-quantum/ml-kem.js';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hexToBytes, bytesToHex, enc } from '../src/bytes.ts';
import { sealChutesRequest, openChutesRequest, openChutesResponse, ChutesStreamOpener, deriveKey, LABEL, CT_LEN } from '../src/chutesE2e.ts';

const V = JSON.parse(readFileSync(new URL('./fixtures/chutes/chutes-e2e-v1-vectors.json', import.meta.url), 'utf8'));
const b64d = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64e = (b: Uint8Array) => btoa(String.fromCharCode(...b));

describe('Chutes e2e v1 primitives (known answers)', () => {
  it('ML-KEM-768: keys, encapsulation, decapsulation and implicit rejection', () => {
    for (const t of V.mlkem768) {
      const kp = ml_kem768.keygen(hexToBytes(t.d + t.z));
      expect(bytesToHex(kp.publicKey)).toBe(t.ek); expect(bytesToHex(kp.secretKey)).toBe(t.dk);
      const { cipherText, sharedSecret } = ml_kem768.encapsulate(kp.publicKey, hexToBytes(t.m));
      expect(bytesToHex(cipherText)).toBe(t.ct); expect(bytesToHex(sharedSecret)).toBe(t.ss);
      expect(bytesToHex(ml_kem768.decapsulate(cipherText, kp.secretKey))).toBe(t.ss);
      const bad = cipherText.slice(); bad[17] ^= 1;
      expect(bytesToHex(ml_kem768.decapsulate(bad, kp.secretKey))).toBe(t.ss_rejected_byte17);
    }
  });
  it('ChaCha20-Poly1305 and HKDF-SHA256', () => {
    for (const t of V.chacha20poly1305) {
      const out = chacha20poly1305(hexToBytes(t.key), hexToBytes(t.nonce), t.aad ? hexToBytes(t.aad) : undefined).encrypt(hexToBytes(t.pt));
      expect(bytesToHex(out)).toBe(t.ct + t.tag);
    }
    for (const t of V.hkdf_sha256) expect(bytesToHex(hkdf(sha256, hexToBytes(t.ikm), hexToBytes(t.salt), hexToBytes(t.info), t.length))).toBe(t.okm);
  });
});

describe('Chutes e2e v1 messages (known answers)', () => {
  it('opens the sealed non-streamed answer', async () => {
    const j = await openChutesResponse(hexToBytes(V.v1.response_blob), hexToBytes(V.v1.response_sk));
    expect(j).toEqual(JSON.parse(V.v1.response_plaintext));
  });
  it('opens the sealed stream to the expected key and texts', () => {
    const sk = hexToBytes(V.v1.response_sk);
    const init = b64d(V.v1.stream_init);
    expect(bytesToHex(deriveKey(ml_kem768.decapsulate(init, sk), init, LABEL.stream))).toBe(V.v1.stream_key);
    const o = new ChutesStreamOpener(sk);
    o.line(`data: {"e2e_init":"${V.v1.stream_init}"}`);
    const texts: string[] = [];
    // Each chunk's plaintext is the instance's SSE text; check the bytes, then the parsed events.
    const key = hexToBytes(V.v1.stream_key);
    V.v1.stream_chunks.forEach((c: string, i: number) => {
      const raw = b64d(c);
      texts.push(new TextDecoder().decode(chacha20poly1305(key, raw.subarray(0, 12)).decrypt(raw.subarray(12))));
      expect(texts[i]).toBe(V.v1.stream_plaintexts[i]);
      o.line(`data: {"e2e":"${c}"}`);
    });
    expect(texts.join('')).toContain('data: ');
  });
  it('request round trip: only the instance key opens it, and it carries a fresh response key', async () => {
    const s = await sealChutesRequest(V.v1.instance_pk, { model: 'm', messages: [{ role: 'user', content: 'hi' }], stream: true });
    expect(s.body.length).toBeGreaterThan(CT_LEN + 28);
    const j = await openChutesRequest(s.body, hexToBytes(V.v1.instance_sk));
    expect(j.messages[0].content).toBe('hi');
    expect(b64d(j.e2e_response_pk)).toHaveLength(1184);
    const other = ml_kem768.keygen(new Uint8Array(64).fill(3));
    await expect(openChutesRequest(s.body, other.secretKey)).rejects.toThrow();
    const s2 = await sealChutesRequest(V.v1.instance_pk, { model: 'm', messages: [] });
    expect(bytesToHex(s2.body.subarray(0, 32))).not.toBe(bytesToHex(s.body.subarray(0, 32))); // fresh every time
    await expect(sealChutesRequest(btoa('short'), {})).rejects.toThrow(/ML-KEM-768/);
  });
});

/** Plays the instance: a stream sealed to the device's response key. */
function instanceStream(responsePkB64: string, sse: string[]) {
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(b64d(responsePkB64));
  const key = deriveKey(sharedSecret, cipherText, LABEL.stream);
  let n = 0;
  const chunk = (t: string) => { const nonce = new Uint8Array(12); nonce[11] = ++n; return `data: {"e2e":"${b64e(new Uint8Array([...nonce, ...chacha20poly1305(key, nonce).encrypt(enc.encode(t))]))}"}`; };
  return { init: `data: {"e2e_init":"${b64e(cipherText)}"}`, chunks: sse.map(chunk) };
}

describe('Chutes stream rules (r0)', () => {
  const setup = async () => {
    const s = await sealChutesRequest(V.v1.instance_pk, { model: 'm', messages: [], stream: true });
    const req = await openChutesRequest(s.body, hexToBytes(V.v1.instance_sk));
    return { o: new ChutesStreamOpener(s.responseSk), pk: req.e2e_response_pk as string };
  };
  const delta = (t: string, fin: string | null = null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: t }, finish_reason: fin }] })}\n\n`;
  it('complete only with the sealed end and a finish reason; events split across chunks', async () => {
    const { o, pk } = await setup();
    const full = delta('Hel') + delta('lo', 'stop') + 'data: {"usage":{"total_tokens":5},"choices":[]}\n\ndata: [DONE]\n\n';
    const st = instanceStream(pk, [full.slice(0, 20), full.slice(20, 90), full.slice(90)]);
    const ev = [st.init, ...st.chunks].flatMap((l) => o.line(l));
    expect(ev.filter((e) => e.kind === 'data').map((e: any) => e.json.choices[0]?.delta?.content).filter(Boolean).join('')).toBe('Hello');
    expect(o.usage.total_tokens).toBe(5);
    expect(o.complete()).toBe(true);
  });
  it('a cut answer (no sealed [DONE]) or a plain relay [DONE] is incomplete', async () => {
    const { o, pk } = await setup();
    const st = instanceStream(pk, [delta('Hel')]);
    [st.init, ...st.chunks, 'data: [DONE]', 'data: {"usage":{"total_tokens":1}}'].forEach((l) => o.line(l));
    expect(o.complete()).toBe(false);
    expect(o.usage).toBeUndefined(); // plain usage lines are not from the enclave
  });
  it('refuses repeats, chunks before the start, a second start, and forged chunks', async () => {
    const { o, pk } = await setup();
    const st = instanceStream(pk, [delta('a'), delta('b')]);
    expect(() => o.line(st.chunks[0])).toThrow(/before the stream start/);
    o.line(st.init);
    expect(() => o.line(st.init)).toThrow(/started twice/);
    o.line(st.chunks[0]);
    expect(() => o.line(st.chunks[0])).toThrow(/repeated/);
    const forged = st.chunks[1].replace(/"e2e":"(.{20})/, (_m, a) => `"e2e":"${a.slice(0, 19)}${a[19] === 'A' ? 'B' : 'A'}`);
    expect(() => o.line(forged)).toThrow();
  });
  it('refuses moved chunks when sealed chunks carry a running token count', async () => {
    const { o, pk } = await setup();
    const u = (t: string, n: number) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: t }, finish_reason: null }], usage: { completion_tokens: n } })}\n\n`;
    const st = instanceStream(pk, [u('a', 1), u('b', 2), u('c', 3)]);
    o.line(st.init); o.line(st.chunks[0]); o.line(st.chunks[2]);
    expect(() => o.line(st.chunks[1])).toThrow(/out of order/);
  });
  it('U-chutesorder2: a chunk without the count is passed on, but the answer no longer counts as fully counted', async () => {
    const { o, pk } = await setup();
    const u = (t: string, n: number) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: t }, finish_reason: null }], usage: { completion_tokens: n } })}\n\n`;
    const st = instanceStream(pk, [u('a', 1), delta('b'), u('c', 3)]);
    o.line(st.init); o.line(st.chunks[0]);
    expect(o.allCounted).toBe(true);
    o.line(st.chunks[1]); o.line(st.chunks[2]);
    expect(o.allCounted).toBe(false);
  });
  it('U-chutesorder2: the Chutes client asks for the count inside the sealed body', async () => {
    const { chutesBody } = await import('../src/chutesChat.ts');
    const m = { model: 'chutes/Qwen/X-TEE', messages: [{ role: 'user' as const, content: 'hi' }] };
    expect(chutesBody({ ...m, continuousUsage: true })).toMatchObject({ model: 'Qwen/X-TEE', stream: true, stream_options: { include_usage: true, continuous_usage_stats: true } });
    expect(chutesBody(m)).not.toHaveProperty('stream_options');
  });
  it('known limit: a dropped middle chunk is not noticed (docs/providers.md says so)', async () => {
    const { o, pk } = await setup();
    const st = instanceStream(pk, [delta('do '), delta('not '), delta('stop', 'stop'), 'data: [DONE]\n\n']);
    const ev = [st.init, st.chunks[0], st.chunks[2], st.chunks[3]].flatMap((l) => o.line(l));
    expect(ev.filter((e) => e.kind === 'data').map((e: any) => e.json.choices[0]?.delta?.content).join('')).toBe('do stop');
    expect(o.complete()).toBe(true);
  });
});
