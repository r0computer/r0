// W3, X2: the onchain part of a receipt check reads through what it is given (the app passes r0's relay), asks only r0's
// contract, and asks r0 only for the list that is the same for everyone.
import { describe, it, expect } from 'vitest';
import { verifyReceipt } from '../src/receiptCheck.ts';
import { ANCHOR_CONTRACT, MAINNET_ANCHOR_CONTRACT } from '../src/anchorCheck.ts';
import { receiptHash, leafOf } from '../src/receipt.ts';

describe('receipt anchor read (W3, X2)', () => {
  it('reads the root through the given function and sends nothing about the receipt to r0', async () => {
    const r: any = { core: { v: 1, kind: 'r0-answer-receipt', model: 'm', requestHash: '11', responseHash: '22', answeredAt: '2026-12-20T00:00:00Z' }, r0: { signer: '0x' + '33'.repeat(20), signature: '0x' } };
    r.receiptHash = receiptHash(r.core);
    const leaf = leafOf(r.receiptHash);
    for (const chainId of [84532, 8453]) {
      const urls: string[] = [], seen: any[] = [];
      const list = (id: number) => ({ v: 1, chainId: id, contract: '0x' + '44'.repeat(20), upTo: 1, nextAt: 2, batches: id === chainId ? [{ leaves: [leaf], tx: '0x' + '55'.repeat(32) }] : [] });
      const fetchImpl = (async (u: string) => { urls.push(u); const m = u.match(/\/receipts\/batches\?chain=(\d+)$/); return { ok: true, status: 200, json: async () => (m ? list(Number(m[1])) : {}) }; }) as any;
      const out = await verifyReceipt(r, { api: 'http://r0.test/api', fetchImpl, read: async (method, params, id) => { seen.push({ method, params, id }); return '0x' + (1797851000).toString(16).padStart(64, '0'); } });
      expect(out.checks.find((c) => c.id === 'anchor')?.status).toBe('pass');
      expect(out.explorer).toBe(`https://${chainId === 8453 ? '' : 'sepolia.'}basescan.org/tx/0x${'55'.repeat(32)}`);
      expect(seen.map((x) => [x.params[0].to, x.id])).toEqual([[chainId === 8453 ? MAINNET_ANCHOR_CONTRACT : ANCHOR_CONTRACT, chainId]]);
      expect(urls.join(' ')).not.toContain(leaf.slice(2));
      expect(urls.filter((u) => u.includes('/receipts/')).sort()).toEqual(['http://r0.test/api/receipts/batches?chain=8453', 'http://r0.test/api/receipts/batches?chain=84532']);
    }
  });
  it('NIGHT-4h: a changed file fails its own row; the chain row says it was not read (never "does not match the chain")', async () => {
    const r: any = { core: { v: 1, kind: 'r0-answer-receipt', model: 'm', requestHash: '11', responseHash: '22', answeredAt: '2026-12-20T00:00:00Z' }, r0: { signer: '0x' + '33'.repeat(20), signature: '0x' } };
    r.receiptHash = receiptHash(r.core);
    r.core = { ...r.core, model: 'changed' };
    let reads = 0;
    const fetchImpl = (async () => ({ ok: true, status: 200, json: async () => ({ v: 1, chainId: 8453, contract: '0x' + '44'.repeat(20), upTo: 1, nextAt: 2, batches: [] }) })) as any;
    const out = await verifyReceipt(r, { api: 'http://r0.test/api', fetchImpl, read: async () => { reads++; return '0x'; } });
    expect(out.ok).toBe(false);
    expect(out.checks.find((c) => c.status === 'fail')).toBeDefined();
    const a = out.checks.find((c) => c.id === 'anchor')!;
    expect(a.status).toBe('skip');
    expect(a.detail).toMatch(/^not read: this file was changed/);
    expect(JSON.stringify(out.checks)).not.toMatch(/Does not match the chain/);
    expect(reads).toBe(0);
  });
});
