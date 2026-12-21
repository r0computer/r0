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
