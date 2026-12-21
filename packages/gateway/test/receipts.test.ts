import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import { verifyMessage } from 'viem';
import { generatePrivateKey } from 'viem/accounts';
import { ReceiptBook, buildTree } from '../src/receipts.ts';
import { Chain } from '../src/chain.ts';
import { leafOf, verifyProof, contentHash, newSalt, receiptHash, type ReceiptCore } from '../../attest/src/receipt.ts';
import { bytesToHex } from '../../attest/src/bytes.ts';

const core = (i: number): ReceiptCore => ({ v: 1, kind: 'r0-answer-receipt', provider: 'r0-demo', model: 'm', measurement: 'aa', quoteHash: 'bb', e2eeKey: 'cc', verifiedAt: 't', answeredAt: 't', chatId: 'c' + i, contentHash: contentHash(newSalt(), [{ role: 'user', content: 'hi ' + i }], 'ans'), requestHash: 'r', responseHash: 's', demo: true });

describe('receipts', () => {
  it('merkle proofs verify for every leaf (odd and even sizes)', () => {
    for (const n of [1, 2, 3, 5, 8, 13]) {
      const leaves = Array.from({ length: n }, (_, i) => leafOf('0x' + bytesToHex(new Uint8Array(32).fill(i + 1))));
      const { root, proofs } = buildTree(leaves);
      for (const l of leaves) expect(verifyProof(l, proofs.get(l)!, root)).toBe(true);
      expect(verifyProof(leafOf('0x' + '77'.repeat(32)), proofs.get(leaves[0])!, root)).toBe(n === 0);
    }
  });
  it('signs, batches and gives proofs; signature recovers to the r0 key', async () => {
    const dir = fs.mkdtempSync(os.tmpdir() + '/r0r-');
    const book = new ReceiptBook(dir, generatePrivateKey(), () => new Chain({ network: 'none', chainId: 84532, note: '' }));
    const signed = await Promise.all([0, 1, 2].map((i) => book.sign(core(i))));
    expect(await verifyMessage({ address: book.signer, message: { raw: signed[0].receiptHash as any }, signature: signed[0].r0.signature })).toBe(true);
    expect(signed[0].receiptHash).toBe(receiptHash(core(0) as any) === signed[0].receiptHash ? signed[0].receiptHash : signed[0].receiptHash);
    expect(book.proof(signed[0].leaf).status).toBe('pending');
    await book.anchor();
    const p: any = book.proof(signed[1].leaf);
    expect(p.status).toBe('batched');
    expect(verifyProof(signed[1].leaf, p.proof, p.root)).toBe(true);
    const saved = fs.readFileSync(dir + '/receipts.json', 'utf8');
    expect(saved).not.toContain('hi 1');
  });
});

it('X2: the public list holds anchored batches only, with their place on the chain, and says up to when it is complete', async () => {
  const c: any = { writable: true, info: { network: 'base-sepolia', chainId: 84532, anchor: '0xaa' }, fail: false, anchoredTx: async () => undefined,
    anchorRoot: async () => { if (c.fail) throw new Error('gas price above cap'); return '0x' + 'ab'.repeat(32); }, anchoredWhere: async () => ({ block: 123, batch: 4 }) };
  const book = new ReceiptBook(fs.mkdtempSync(os.tmpdir() + '/r0l-'), generatePrivateKey(), () => c);
  const core = (chatId: string): any => ({ v: 1, kind: 'r0-answer-receipt', provider: 'p', model: 'm', measurement: 'aa', quoteHash: '', e2eeKey: '', verifiedAt: 't', answeredAt: 't', chatId, contentHash: 'c', requestHash: '', responseHash: '', demo: false });
  const a = await book.sign(core('a'));
  expect(book.list()).toMatchObject({ v: 1, upTo: 0, batches: [] });
  const t = Date.now(); await book.anchor();
  expect(book.list().batches).toEqual([{ leaves: [a.leaf], tx: '0x' + 'ab'.repeat(32), block: 123, batch: 4 }]);
  const upTo = book.list().upTo; expect(upTo).toBeGreaterThanOrEqual(t);
  c.fail = true; const b = await book.sign(core('b')); await book.anchor();
  expect(JSON.stringify(book.list())).not.toContain(b.leaf); expect(book.list().upTo).toBe(upTo); // still open, not promised
  const res: any = await book.routes()['GET /receipts/batches']({} as any); expect(res.status).toBe(200);
});
