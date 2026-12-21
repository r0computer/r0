import { describe, it, expect } from 'vitest';
import { receiptKey } from '../src/makeReceipt.ts';
import { receiptCoreError } from '../src/receipt.ts';

describe('receipt key format (P6d)', () => {
  it('keeps hex keys and writes a base64 ML-KEM-768 key as the same bytes in hex', () => {
    expect(receiptKey('0xABcd12')).toBe('0xABcd12');
    const bytes = new Uint8Array(1184).map((_, i) => (i * 37) & 255);
    const b64 = btoa(String.fromCharCode(...bytes));
    const hex = receiptKey(b64);
    expect(hex).toBe([...bytes].map((b) => b.toString(16).padStart(2, '0')).join(''));
    const core = { v: 1, kind: 'r0-answer-receipt', provider: 'chutes', model: 'chutes/Qwen/Qwen3.8-27B-TEE', measurement: 'ab'.repeat(32), quoteHash: '', e2eeKey: hex,
      verifiedAt: '2026-12-20T23:00:00.000Z', answeredAt: '2026-12-20T23:00:01.000Z', chatId: '', contentHash: 'cd'.repeat(32), requestHash: 'ef'.repeat(32), responseHash: '01'.repeat(32), demo: false };
    expect(receiptCoreError(core)).toBeUndefined();
    expect(receiptCoreError({ ...core, e2eeKey: b64 })).toBe('bad field e2eeKey');
  });
});
