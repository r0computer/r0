import { describe, it, expect } from 'vitest';
import { ed25519 } from '@noble/curves/ed25519.js';
import { encryptRequest, decryptRequest, E2eeSseDecoder, answerKeyOpener, KIND_EVENT, KIND_END, padmeLen } from '../src/e2ee.ts';
import { bytesToHex, randomBytes } from '../src/bytes.ts';
import { prepareE2eeV4Request } from '@nearai/inference-sdk';

const sk = randomBytes(32);
const pk = bytesToHex(ed25519.getPublicKey(sk));
const PATH = '/v1/chat/completions';

function sse(srv: ReturnType<typeof decryptRequest>, events: object[]) {
  let s = '';
  events.forEach((e, i) => { s += `data: ${JSON.stringify({ id: 'x', encrypted_event: srv.seal(e, KIND_EVENT, i, false) })}\n\n`; });
  s += `data: ${JSON.stringify({ encrypted_end: srv.seal({ chunk_count: events.length }, KIND_END, events.length, true), usage: { total_tokens: 3 } })}\n\n`;
  return s + 'data: [DONE]\n\n';
}

describe('NEAR E2EE v4', () => {
  it('padme', () => { expect(padmeLen(1000)).toBe(1024); expect(padmeLen(300)).toBe(304); });
  it('round trip with streaming + truncation detection', () => {
    const c = encryptRequest(pk, PATH, { model: 'm', stream: true, messages: [{ role: 'user', content: 'top secret prompt' }] });
    expect(JSON.stringify(c.body)).not.toContain('secret');
    const srv = decryptRequest(sk, c.headers, c.body, PATH);
    expect(srv.payload.messages[0].content).toBe('top secret prompt');
    const wire = sse(srv, [{ id: 'x', choices: [{ delta: { content: 'hel' } }] }, { id: 'x', choices: [{ delta: { content: 'lo' } }] }]);
    const d = new E2eeSseDecoder(c);
    const out = d.push(wire);
    expect(out.map((o) => o.choices[0].delta.content).join('')).toBe('hello');
    expect(d.done).toBe(true);
    expect(d.usage.total_tokens).toBe(3);
    // drop the first event -> sequence/AAD mismatch
    const d2 = new E2eeSseDecoder(c);
    const parts = wire.split('\n\n');
    expect(() => d2.push(parts.slice(1).join('\n\n'))).toThrow();
    // drop the end marker -> refuses [DONE]
    const d3 = new E2eeSseDecoder(c);
    expect(() => d3.push([parts[0], parts[1], parts[3], ''].join('\n\n'))).toThrow(/encrypted_end/);
  });
  it('U-share-proof: the answer key opens the response stream alone, and only that one', () => {
    const c = encryptRequest(pk, PATH, { model: 'm', stream: true, messages: [{ role: 'user', content: 'secret question' }] });
    expect(c.answerKey()).toBeUndefined();
    const srv = decryptRequest(sk, c.headers, c.body as any, PATH);
    const events = [{ choices: [{ delta: { content: 'Hel' } }] }, { choices: [{ delta: { content: 'lo' } }] }];
    const wire = sse(srv, events);
    const own = new E2eeSseDecoder(c);
    expect(own.push(wire)).toEqual(events);
    const key = c.answerKey()!;
    expect(Object.keys(key).sort()).toEqual(['clientPub', 'path', 'requestNonce', 'rk', 'stream', 'v']);
    const viewer = new E2eeSseDecoder(answerKeyOpener(key));
    expect(viewer.push(wire)).toEqual(events);
    expect(viewer.done).toBe(true);
    // A key with any field changed opens nothing; another answer's key does not open this one.
    for (const f of ['rk', 'clientPub', 'requestNonce'] as const) {
      const bad = { ...key, [f]: key[f].replace(/^./, (x) => (x === '0' ? '1' : '0')) };
      expect(() => new E2eeSseDecoder(answerKeyOpener(bad)).push(wire)).toThrow();
    }
    expect(() => new E2eeSseDecoder(answerKeyOpener({ ...key, path: '/v1/x' })).push(wire)).toThrow();
    const c2 = encryptRequest(pk, PATH, { model: 'm', stream: true, messages: [] });
    const srv2 = decryptRequest(sk, c2.headers, c2.body as any, PATH);
    new E2eeSseDecoder(c2).push(sse(srv2, events));
    expect(() => new E2eeSseDecoder(answerKeyOpener(c2.answerKey()!)).push(wire)).toThrow();
  });
  it('server rejects a request bound to another path/model (AAD)', () => {
    const c = encryptRequest(pk, PATH, { model: 'm', stream: true });
    expect(() => decryptRequest(sk, c.headers, { ...c.body, model: 'other' }, PATH)).toThrow();
    expect(() => decryptRequest(sk, c.headers, c.body, '/v1/completions')).toThrow();
  });
  it('interop: the official NEAR SDK request decrypts with our server and our response decrypts in the SDK', async () => {
    const req = new Request('https://cloud-api.near.ai/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'm', stream: true, messages: [{ role: 'user', content: 'hi from sdk' }] }) });
    const prep: any = await prepareE2eeV4Request({ request: req, modelKey: { signingAlgo: 'ed25519', publicKey: pk } } as any);
    const headers: Record<string, string> = {};
    prep.request.headers.forEach((v: string, k: string) => { headers[k] = v; });
    const body = await prep.request.json();
    const srv = decryptRequest(sk, headers, body, PATH);
    expect(srv.payload.messages[0].content).toBe('hi from sdk');
    const wire = sse(srv, [{ id: 'x', choices: [{ delta: { content: 'ok' } }] }]);
    const res = await prep.decryptResponse(new Response(wire, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    const text = await res.text();
    expect(text).toContain('"content":"ok"');
  });
});
