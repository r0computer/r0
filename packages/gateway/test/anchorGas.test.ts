// C1: anchoring waits while the gas price is above the cap, so a fee spike on Base Sepolia never drains the testnet key.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import { generatePrivateKey } from 'viem/accounts';
import { Chain } from '../src/chain.ts';
import { ReceiptBook } from '../src/receipts.ts';
import { contentHash, newSalt, type ReceiptCore } from '../../attest/src/receipt.ts';

function fakeChain(gasWei: bigint) {
  const c = new Chain({ network: 'none', chainId: 84532, anchor: '0x0000000000000000000000000000000000000001', note: 'test' });
  const sent: unknown[] = [];
  (c as any).wallet = { account: {}, writeContract: async (a: unknown) => { sent.push(a); return '0xab'; } };
  c.pub = { getBlock: async () => ({ baseFeePerGas: gasWei }), waitForTransactionReceipt: async () => ({}) };
  c.info.network = 'base-sepolia';
  return { c, sent };
}

describe('anchoring gas cap', () => {
  it('default cap is 0.5 gwei', () => { expect(fakeChain(1n).c.maxGasWei).toBe(500_000_000n); });
  it('sends nothing above the cap, keeps the batch, anchors it once the price is back down', async () => {
    const f = fakeChain(2_000_000_000n);
    const book = new ReceiptBook(fs.mkdtempSync(os.tmpdir() + '/r0g-'), generatePrivateKey(), () => f.c);
    const core: ReceiptCore = { v: 1, kind: 'r0-answer-receipt', provider: 'near-ai', model: 'm', measurement: 'aa', quoteHash: 'bb', e2eeKey: 'cc', verifiedAt: 't', answeredAt: 't', chatId: 'x', contentHash: contentHash(newSalt(), [{ role: 'user', content: 'q' }], 'a'), requestHash: 'r', responseHash: 's', demo: false };
    const s = await book.sign(core);
    await book.anchor();
    expect(f.sent).toHaveLength(0);
    expect((book.proof(s.leaf) as any).status).toBe('batched');
    f.c.pub.getBlock = async () => ({ baseFeePerGas: 1_000_000n });
    await book.anchor();
    expect(f.sent).toHaveLength(1);
    expect((book.proof(s.leaf) as any).status).toBe('anchored');
    await book.anchor();
    expect(f.sent).toHaveLength(1);
  });
  it('a restart after sending does not send the same batch again, and later batches go on', async () => {
    const f = fakeChain(1n), dir = fs.mkdtempSync(os.tmpdir() + '/r0g-'), key = generatePrivateKey();
    let onchain = 0n;
    f.c.pub.readContract = async () => onchain;
    const nf = () => { const e = new Error('Transaction receipt with hash "0xab" could not be found.'); e.name = 'TransactionReceiptNotFoundError'; throw e; };
    f.c.pub.getTransactionReceipt = async () => (onchain ? { status: 'success' } : nf());
    f.c.pub.getTransaction = async () => nf();
    f.c.pub.waitForTransactionReceipt = async () => { throw new Error('the gateway stopped here'); };
    const core = (chatId: string): ReceiptCore => ({ v: 1, kind: 'r0-answer-receipt', provider: 'near-ai', model: 'm', measurement: 'aa', quoteHash: 'bb', e2eeKey: 'cc', verifiedAt: 't', answeredAt: 't', chatId, contentHash: contentHash(newSalt(), [{ role: 'user', content: 'q' }], 'a'), requestHash: 'r', responseHash: 's', demo: false });
    const book = new ReceiptBook(dir, key, () => f.c);
    const a = await book.sign(core('a'));
    await book.anchor();
    expect(f.sent).toHaveLength(1);
    onchain = 1766300000n; // it did land
    f.c.pub.waitForTransactionReceipt = async () => ({ status: 'success' });
    const again = new ReceiptBook(dir, key, () => f.c);
    const b = await again.sign(core('b'));
    await again.anchor();             // ANCHOR-1min: this round only finds out that the first one landed
    expect(f.sent).toHaveLength(1);
    await again.anchor();
    expect(f.sent).toHaveLength(2); // only the new batch
    expect(again.proof(a.leaf) as any).toMatchObject({ status: 'anchored', anchored: { txHash: '0xab' } });
    expect((again.proof(b.leaf) as any).status).toBe('anchored');
  });
  it('a reverted transaction does not count as anchored', async () => {
    const f = fakeChain(1n);
    f.c.pub.waitForTransactionReceipt = async () => ({ status: 'reverted' });
    await expect(f.c.anchorRoot(('0x' + '11'.repeat(32)) as any, 1)).rejects.toThrow(/reverted/);
  });
});

describe('one key, several senders (review 2026-12-21)', () => {
  it('a transaction that replaced ours does not count as ours; the batch is sent again', async () => {
    const f = fakeChain(1n), root = '0x' + '12'.repeat(32), log = (r: string) => ({ transactionHash: '0xcd', logs: [{ address: f.c.info.anchor, topics: ['0x', '0x0', r] }] });
    f.c.pub.waitForTransactionReceipt = async () => log('0x' + '99'.repeat(32));
    await expect(f.c.anchorRoot(root as any, 1)).rejects.toThrow(/replaced/);
    f.c.pub.waitForTransactionReceipt = async () => log(root);
    // ANCHOR-1min: a transaction with our root that landed instead (our replacement, same number) is the one named
    await expect(f.c.anchorRoot(root as any, 1)).resolves.toBe('0xcd');
  });
  it('sends wait for each other, also after a failure', async () => {
    const f = fakeChain(1n); let open = 0, most = 0, n = 0; f.c.info.registry = f.c.info.anchor;
    f.c.pub.waitForTransactionReceipt = async () => { open++; most = Math.max(most, open); await new Promise((r) => setTimeout(r, 10)); open--; if (n++ === 0) throw new Error('timeout'); return {}; };
    const rec = { measurement: '0x', quoteHash: '0x', composeHash: '0x', mrtd: '0x', provider: 'p', model: 'm', verifiedAt: 1 } as any;
    const r = await Promise.allSettled([f.c.anchorRoot('0x01', 1), f.c.recordAttestation(rec), f.c.anchorRoot('0x02', 1)]);
    expect(r.map((x) => x.status)).toEqual(['rejected', 'fulfilled', 'fulfilled']); expect(most).toBe(1);
  });
});
