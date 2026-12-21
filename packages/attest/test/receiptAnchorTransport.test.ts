// W3, X2: the onchain part of a receipt check reads through what it is given (the app passes r0's relay), asks only r0's
// contract, and asks r0 only for the list that is the same for everyone.
import { describe, it, expect } from 'vitest';
import { verifyReceipt } from '../src/receiptCheck.ts';
import { ANCHOR_CONTRACT } from '../src/anchorCheck.ts';
import { receiptHash, leafOf } from '../src/receipt.ts';

describe('receipt anchor read (W3, X2)', () => {
  it('reads the root through the given function and sends nothing about the receipt to r0', async () => {
    const r: any = { core: { v: 1, kind: 'r0-answer-receipt', model: 'm', requestHash: '11', responseHash: '22', answeredAt: '2026-12-20T00:00:00Z' }, r0: { signer: '0x' + '33'.repeat(20), signature: '0x' } };
    r.receiptHash = receiptHash(r.core);
    const leaf = leafOf(r.receiptHash), urls: string[] = [], seen: any[] = [];
    const fetchImpl = (async (u: string) => { urls.push(u); return { ok: true, status: 200, json: async () => (u.endsWith('/receipts/batches') ? { v: 1, chainId: 84532, contract: '0x' + '44'.repeat(20), upTo: 1, nextAt: 2, batches: [{ leaves: [leaf], tx: '0x' + '55'.repeat(32) }] } : {}) }; }) as any;
    const out = await verifyReceipt(r, { api: 'http://r0.test/api', fetchImpl, read: async (method, params) => { seen.push({ method, params }); return '0x' + (1797851000).toString(16).padStart(64, '0'); } });
    expect(out.checks.find((c) => c.id === 'anchor')?.status).toBe('pass');
    expect(out.explorer).toContain('55'.repeat(32));
    expect(seen.map((x) => x.params[0].to)).toEqual([ANCHOR_CONTRACT]);
    expect(urls.join(' ')).not.toContain(leaf.slice(2)); expect(urls).toContain('http://r0.test/api/receipts/batches');
  });
});
