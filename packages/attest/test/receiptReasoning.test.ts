// Item 76: receipts cover the model's reasoning with a second salted hash.
import { describe, it, expect } from 'vitest';
import { contentHash, reasoningHash, receiptCoreError, newSalt, type Receipt } from '../src/receipt.ts';
import { verifyReceiptLocal } from '../src/receiptCheck.ts';
import { bytesToHex } from '../src/bytes.ts';

const core = (extra: object = {}) => ({ v: 1, kind: 'r0-answer-receipt', provider: 'p', model: 'm', measurement: '', quoteHash: '', e2eeKey: 'ab', verifiedAt: '2026-12-20T01:00:00Z', answeredAt: '2026-12-20T01:00:01Z', chatId: '', contentHash: 'a'.repeat(64), requestHash: '', responseHash: '', demo: true, ...extra });

describe('reasoning hash in receipts', () => {
  it('r0 signs a core with a well-formed reasoning hash, and nothing else in that field', () => {
    expect(receiptCoreError(core({ reasoningHash: 'b'.repeat(64) }))).toBeUndefined();
    expect(receiptCoreError(core({ reasoningHash: 'some text from the chat' }))).toBe('bad field reasoningHash');
    expect(receiptCoreError(core({ reasoningHash: 1 }))).toBe('bad field reasoningHash');
  });
  it('the reasoning hash cannot stand in for the content hash, and depends on the salt', () => {
    const s = newSalt();
    expect(reasoningHash(s, 'x')).not.toBe(contentHash(s, [], 'x'));
    expect(reasoningHash(s, 'x')).not.toBe(reasoningHash(newSalt(), 'x'));
  });
  it('checks: pass, changed -> fail, older receipt with reasoning in the file -> warn (never pass), no content -> skip', async () => {
    const salt = newSalt();
    const msgs = [{ role: 'user', content: 'q' }];
    const base = (c: object, content?: Receipt['content']): Receipt => ({ core: core({ contentHash: contentHash(salt, msgs, 'a'), ...c }) as any, receiptHash: '0x' + '0'.repeat(64), r0: { signer: '0x' + '1'.repeat(40), signature: '0x' }, salt: content ? bytesToHex(salt) : undefined, content });
    const st = async (r: Receipt) => (await verifyReceiptLocal(r, undefined, undefined, 'test')).find((c) => c.id === 'reasoning')?.status;
    const rh = reasoningHash(salt, 'because');
    expect(await st(base({ reasoningHash: rh }, { messages: msgs, answer: 'a', reasoning: 'because' }))).toBe('pass');
    expect(await st(base({ reasoningHash: rh }, { messages: msgs, answer: 'a', reasoning: 'because!' }))).toBe('fail');
    expect(await st(base({ reasoningHash: rh }, { messages: msgs, answer: 'a' }))).toBe('fail');
    expect(await st(base({}, { messages: msgs, answer: 'a', reasoning: 'because' }))).toBe('warn');
    expect(await st(base({ reasoningHash: rh }))).toBe('skip');
    expect(await st(base({}, { messages: msgs, answer: 'a' }))).toBeUndefined();
  });
});
