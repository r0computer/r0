import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pqKeypair, pqSign, pqVerify, pqKeyId } from '../../attest/src/pqsig.ts';
import { ReceiptBook } from '../../gateway/src/receipts.ts';
import { verifyReceiptLocal } from '../src/lib/receiptVerify.ts';
import { randomBytes, bytesToHex } from '../../attest/src/bytes.ts';
import type { Receipt, ReceiptCore } from '../../attest/src/receipt.ts';

const core: ReceiptCore = {
  v: 1, kind: 'r0-answer-receipt', provider: 'r0-demo', model: 'demo/llama-sim', measurement: 'm', quoteHash: 'q', e2eeKey: 'k',
  verifiedAt: '2026-12-19T10:00:00Z', answeredAt: '2026-12-19T10:00:05Z', chatId: '', contentHash: 'a'.repeat(64), requestHash: 'r', responseHash: 's', demo: true,
} as any;

describe('ML-DSA-65 receipt signatures', () => {
  const kp = pqKeypair(randomBytes(32));
  const rh = '0x' + 'ab'.repeat(32);
  it('sign / verify, and any change fails', () => {
    const s = pqSign(rh, kp);
    expect(pqVerify(rh, s)).toBe(true);
    expect(s.signature.length).toBe(3309 * 2);
    expect(pqVerify('0x' + 'ac'.repeat(32), s)).toBe(false);
    const bad = { ...s, signature: s.signature.replace(/^../, (x) => (x === '00' ? '01' : '00')) };
    expect(pqVerify(rh, bad)).toBe(false);
    expect(pqVerify(rh, { ...s, publicKey: bytesToHex(pqKeypair(randomBytes(32)).publicKey) })).toBe(false);
    expect(pqVerify(rh, { ...s, alg: 'other' as any })).toBe(false);
    expect(pqVerify(rh, { ...s, signature: 'zz' })).toBe(false); // malformed never throws
  });
  it('key id is stable and short', () => {
    expect(pqKeyId(kp.publicKey)).toBe(pqKeyId(bytesToHex(kp.publicKey)));
    expect(pqKeyId(kp.publicKey)).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe('gateway receipts carry both signatures, and the browser checks both', async () => {
  const seed = bytesToHex(randomBytes(32));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0rb-'));
  const book = new ReceiptBook(dir, ('0x' + bytesToHex(randomBytes(32))) as any, () => ({ writable: false } as any), seed);
  const signed = await book.sign(core);
  const r: Receipt = { core, receiptHash: signed.receiptHash, r0: signed.r0, r0pq: signed.r0pq };
  const status = (checks: { id: string; status: string }[], id: string) => checks.find((c) => c.id === id)?.status;
  it('same seed gives the same key (stable across restarts)', () => {
    expect(new ReceiptBook(dir, ('0x' + bytesToHex(randomBytes(32))) as any, () => ({ writable: false } as any), seed).pqKeyId).toBe(book.pqKeyId);
  });
  it('a new receipt passes both checks with the published key', async () => {
    const c = await verifyReceiptLocal(r, signed.r0.signer, book.pqKeyId);
    expect(status(c, 'r0sig')).toBe('pass');
    expect(status(c, 'r0pq')).toBe('pass');
  });
  it('an older receipt without it is skipped, not failed', async () => {
    const { r0pq, ...old } = r;
    expect(status(await verifyReceiptLocal(old as Receipt, signed.r0.signer, book.pqKeyId), 'r0pq')).toBe('skip');
  });
  it('a different key warns, a tampered receipt fails', async () => {
    expect(status(await verifyReceiptLocal(r, signed.r0.signer, 'f'.repeat(32)), 'r0pq')).toBe('warn');
    const t = { ...r, core: { ...core, model: 'other' } } as Receipt;
    const c = await verifyReceiptLocal(t, signed.r0.signer, book.pqKeyId);
    expect(status(c, 'r0pq')).toBe('fail');
    expect(status(c, 'hash')).toBe('fail');
  });
});
