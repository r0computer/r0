import { describe, it, expect } from 'vitest';
import { enclaveKeyNote, RECEIPT_KEY_RULE } from '../src/receiptCheck.ts';

describe('U-receiptkey: the enclave line says what a receipt alone shows', () => {
  it('names the proof file as the check of the key, and the rule only for receipts made under it', () => {
    const before = enclaveKeyNote({ answeredAt: '2026-12-21T12:00:00Z' } as any), after = enclaveKeyNote({ answeredAt: RECEIPT_KEY_RULE } as any);
    for (const n of [before, after]) expect(n).toContain('answer proof file');
    expect(before).toContain('made before r0 checked');
    expect(after).toContain('only after fetching this enclave signature from the provider');
    expect(enclaveKeyNote({ answeredAt: 'garbage' } as any)).toContain('made before');
  });
});
