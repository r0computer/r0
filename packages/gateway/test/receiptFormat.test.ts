import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import { generatePrivateKey } from 'viem/accounts';
import { ed25519 } from '@noble/curves/ed25519.js';
import { ReceiptBook } from '../src/receipts.ts';
import { Chain } from '../src/chain.ts';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';
import { receiptCoreError } from '../../attest/src/receipt.ts';
import { bytesToHex } from '../../attest/src/bytes.ts';

const sk = ed25519.utils.randomSecretKey(), pk = bytesToHex(ed25519.getPublicKey(sk));
const base = { v: 1, kind: 'r0-answer-receipt', provider: 'near-ai', model: 'Qwen/Qwen3.8-27B', measurement: 'ab'.repeat(48), quoteHash: 'cd'.repeat(32), e2eeKey: pk,
  verifiedAt: '2026-12-19T10:00:00.000Z', answeredAt: '2026-12-19T10:00:05.123Z', chatId: 'chatcmpl-12ab', contentHash: 'a'.repeat(64), requestHash: 'b'.repeat(64), responseHash: 'c'.repeat(64), demo: false };
const text = `${base.model}:${base.requestHash}:${base.responseHash}`;
const sig = { text, signature: bytesToHex(ed25519.sign(new TextEncoder().encode(text), sk)), signing_key: pk, algo: 'ed25519' };
const req = (body: unknown, ip?: string) => ({ method: 'POST', path: '/receipts', query: new URLSearchParams(), headers: {}, body: new TextEncoder().encode(JSON.stringify(body)), ip, via: ip ? undefined : 'ohttp' }) as any;

describe('receipt format (a receipt never carries content)', () => {
  setLogSink(() => {});
  it('accepts a real-looking core with a valid enclave signature', () => {
    expect(receiptCoreError(base)).toBeUndefined();
    expect(receiptCoreError({ ...base, enclaveSig: sig })).toBeUndefined();
    expect(receiptCoreError({ ...base, quoteHash: '', chatId: '', requestHash: '', responseHash: '', demo: true })).toBeUndefined();
  });
  it('refuses free text, nested data, wrong types and unverifiable enclave signatures', () => {
    const bad: Record<string, unknown>[] = [
      { model: 'tell me about my diagnosis' }, { model: 'x'.repeat(200) }, { provider: { a: 1 } }, { measurement: 'has spaces in it' },
      { quoteHash: 'q' }, { e2eeKey: 'not hex' }, { verifiedAt: 'yesterday' }, { chatId: 'a b' }, { requestHash: 'r' }, { demo: 'no' }, { demo: undefined },
      { enclaveSig: { ...sig, text: 'the whole conversation' } }, { enclaveSig: { ...sig, extra: 'x' } }, { enclaveSig: [sig] }, { enclaveSig: { ...sig, signature: '00'.repeat(64) } },
      { note: 'hi' },
    ];
    for (const b of bad) expect(receiptCoreError({ ...base, ...b }), JSON.stringify(b)).toBeTruthy();
    expect(receiptCoreError(null)).toBeTruthy();
    expect(receiptCoreError([base])).toBeTruthy();
  });
  it('the gateway route refuses them, and limits direct (not relayed) writes per IP', async () => {
    const book = new ReceiptBook(fs.mkdtempSync(os.tmpdir() + '/r0rf-'), generatePrivateKey(), () => new Chain({ network: 'none', chainId: 84532, note: '' }));
    const route = book.routes()['POST /receipts'];
    expect((await route(req({ ...base, model: 'my secret question' }))).status).toBe(400);
    expect((await route(req({ ...base, enclaveSig: sig }))).status).toBe(200);
    const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, relayLimitPerMin: 100, maxBody: 1_000_000,
      writeLimitPerMin: 3, extraRoutes: book.routes() } as any);
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await app.handle(req({ ...base, contentHash: String(i).repeat(64) }, '203.0.113.7'))).status);
    expect(codes).toEqual([200, 200, 200, 429, 429]);
    expect((await app.handle(req({ ...base, contentHash: 'e'.repeat(64) }, '203.0.113.8'))).status).toBe(200);
  });
});

import { SeenSignatures } from '../src/sigSeen.ts';
describe('U-receiptkey: r0 signs only enclave signatures it fetched from the provider', () => {
  setLogSink(() => {});
  const get = (path: string) => ({ method: 'GET', path: path.split('?')[0], query: new URL('http://x' + path).searchParams, headers: {}, body: new Uint8Array(), via: 'ohttp' }) as any;
  it('a core with a made-up enclave key is refused; the same core with a signature fetched through r0 is signed', async () => {
    const book = new ReceiptBook(fs.mkdtempSync(os.tmpdir() + '/r0rk-'), generatePrivateKey(), () => new Chain({ network: 'none', chainId: 84532, note: '' }));
    const seen = new SeenSignatures();
    book.seenSignatures = seen;
    const upstream = await MockUpstream.create(0);
    const model = upstream.models()[0].id;
    const core = { ...base, model, enclaveSig: { ...sig, text: `${model}:${base.requestHash}:${base.responseHash}` } };
    core.enclaveSig.signature = bytesToHex(ed25519.sign(new TextEncoder().encode(core.enclaveSig.text), sk));
    // The forger's own key: well-formed and verifies, but no provider ever gave it.
    const forged = await book.routes()['POST /receipts'](req(core));
    expect(forged.status).toBe(400);
    expect(JSON.stringify(forged.body)).toContain('not fetched from the provider');
    // Without an enclave signature nothing changes (the verifier shows "no enclave signature").
    expect((await book.routes()['POST /receipts'](req(base))).status).toBe(200);
    // The provider answers /v1/signature with this signature: r0 notes it and then signs the receipt.
    (upstream as any).signature = async () => ({ status: 200, contentType: 'application/json', body: new TextEncoder().encode(JSON.stringify({ text: core.enclaveSig.text, signature: core.enclaveSig.signature, signing_address: pk.toUpperCase(), signing_algo: 'ed25519' })) });
    const app = createApp({ upstream, issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, relayLimitPerMin: 100, maxBody: 1_000_000,
      seenSignatures: seen, extraRoutes: book.routes() } as any);
    expect((await app.handle(get(`/v1/signature?id=chatcmpl-12ab&model=${encodeURIComponent(model)}`))).status).toBe(200);
    expect((await app.handle(req(core))).status).toBe(200);
    // Changing anything in the signature makes it a different one.
    const other = bytesToHex(ed25519.sign(new TextEncoder().encode(core.enclaveSig.text + 'x'), sk));
    expect(seen.has({ ...core.enclaveSig, signature: other })).toBe(false);
  });
  it('refuses a receipt dated more than 10 minutes ahead', async () => {
    const book = new ReceiptBook(fs.mkdtempSync(os.tmpdir() + '/r0rt-'), generatePrivateKey(), () => new Chain({ network: 'none', chainId: 84532, note: '' }));
    const later = new Date(Date.now() + 3600_000).toISOString();
    expect((await book.routes()['POST /receipts'](req({ ...base, answeredAt: later }))).status).toBe(400);
    expect((await book.routes()['POST /receipts'](req({ ...base, verifiedAt: later }))).status).toBe(400);
    expect((await book.routes()['POST /receipts'](req({ ...base, answeredAt: new Date().toISOString() }))).status).toBe(200);
  });
  it('forgets after the time limit and keeps at most max entries', () => {
    let t = 0;
    const s = new SeenSignatures(1000, 2, () => t);
    const body = (n: number) => new TextEncoder().encode(JSON.stringify({ text: `m:${n}`, signature: 'aa', signing_address: 'bb' }));
    const has = (n: number) => s.has({ text: `m:${n}`, signature: 'aa', signing_key: 'bb' });
    s.note(body(1)); t = 500; s.note(body(2));
    expect(has(1) && has(2)).toBe(true);
    s.note(body(3));
    expect([has(1), has(2), has(3)]).toEqual([false, true, true]);
    t = 1600;
    expect([has(2), has(3)]).toEqual([false, false]);
    s.note(new TextEncoder().encode('not json')); s.note(new TextEncoder().encode('{"text":1}'));
    expect(s.size).toBe(0);
  });
});
