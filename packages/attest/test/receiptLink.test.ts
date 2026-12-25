// NIGHT-1: a receipt in a link to the proof site's checker (shareable form only; hostile input on the proof site).
import { describe, it, expect } from 'vitest';
import { contentHash, receiptHash, newSalt, type Receipt } from '../src/receipt.ts';
import { receiptLink, receiptFromHash, shareableReceipt, RECEIPT_LINK_PREFIX, PROOF_CHECK_URL, MAX_RECEIPT_LINK_CHARS } from '../src/receiptLink.ts';
import { bytesToHex } from '../src/bytes.ts';

const salt = newSalt(), messages = [{ role: 'user' as const, content: 'SECRET question ünïcode' }], answer = 'SECRET answer';
const core: any = { v: 1, kind: 'r0-answer-receipt', provider: 'near-ai', model: 'Qwen/Qwen3.6-35B-A3B-FP8', measurement: 'aa', quoteHash: '', e2eeKey: '', verifiedAt: '2026-12-25T00:00:00Z', answeredAt: '2026-12-25T00:00:01Z', chatId: 'c1', contentHash: contentHash(salt, messages, answer), requestHash: '', responseHash: '', demo: false };
const r = { format: 2, core, receiptHash: receiptHash(core), r0: {}, salt: bytesToHex(salt), content: { messages, answer } } as unknown as Receipt;

describe('receipt link', () => {
  it('holds only the shareable form, after the #, and reads back to the same receipt', () => {
    const link = receiptLink(r);
    expect(link.startsWith(PROOF_CHECK_URL + RECEIPT_LINK_PREFIX)).toBe(true);
    const hash = link.slice(link.indexOf('#'));
    expect(/^#r=[A-Za-z0-9_-]+$/.test(hash)).toBe(true);
    const back = JSON.parse(receiptFromHash(hash)!);
    expect(back).toEqual(JSON.parse(JSON.stringify(shareableReceipt(r))));
    expect(back.salt).toBeUndefined(); expect(back.content).toBeUndefined();
    expect(back.receiptHash).toBe(r.receiptHash);
    expect(Buffer.from(hash.slice(3), 'base64url').toString()).not.toMatch(/SECRET|ünïcode/);
    expect(link.length).toBeLessThan(MAX_RECEIPT_LINK_CHARS);
  });
  it('ignores other hashes and refuses broken links with a sentence', () => {
    expect(receiptFromHash('')).toBeUndefined();
    expect(receiptFromHash('#check')).toBeUndefined();
    expect(() => receiptFromHash('#r=')).toThrow(/cut/);
    expect(() => receiptFromHash('#r=abc$def')).toThrow(/characters/);
    expect(() => receiptFromHash('#r=' + 'A'.repeat(MAX_RECEIPT_LINK_CHARS + 1))).toThrow(/longer/);
    expect(typeof receiptFromHash('#r=AAAA')).toBe('string'); // shape is the checker's job (receiptIn)
  });
});
