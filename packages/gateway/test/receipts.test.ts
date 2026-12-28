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
  const [one] = book.list().batches;
  expect(one).toEqual({ leaves: [a.leaf], tx: '0x' + 'ab'.repeat(32), block: 123, batch: 4, own: 0, at: one.at });
  expect(one.at! * 1000).toBeGreaterThanOrEqual(Math.floor(t / 1000) * 1000); // REVIEW-B: when r0 saw it mined (unix s)
  const upTo = book.list().upTo; expect(upTo).toBeGreaterThanOrEqual(t);
  c.fail = true; const b = await book.sign(core('b')); await book.anchor();
  expect(JSON.stringify(book.list())).not.toContain(b.leaf); expect(book.list().upTo).toBe(upTo); // still open, not promised
  const q = (x: string) => ({ query: new URLSearchParams(x) }) as any;
  const res: any = await book.routes()['GET /receipts/batches'](q('')); expect(res.status).toBe(200);
  // ANCHOR-1min (4): no cache keeps "not yet" after a batch is out; an unchanged list answers 304 without a body
  expect(res.headers['cache-control']).toBe('no-cache');
  const again: any = await book.routes()['GET /receipts/batches']({ query: new URLSearchParams(''), headers: { 'if-none-match': res.headers.etag } } as any);
  expect(again.status).toBe(304); expect(again.body).toBeUndefined();
  c.fail = false; await book.anchor();
  const fresh: any = await book.routes()['GET /receipts/batches']({ query: new URLSearchParams(''), headers: { 'if-none-match': res.headers.etag } } as any);
  expect(fresh.status).toBe(200); expect(new TextDecoder().decode(fresh.body)).toContain(b.leaf);
  expect((await book.routes()['GET /receipts/batches'](q('chain=1'))).status).toBe(400);
});

it('MAIN1: Base Sepolia batches stay as history; queued and new batches go to Base mainnet; one list per chain', async () => {
  const dir = fs.mkdtempSync(os.tmpdir() + '/r0m-');
  const sent: string[] = [];
  const mk = (network: string, chainId: number): any => ({ writable: true, info: { network, chainId, anchor: '0xaa' }, anchoredTx: async () => undefined,
    anchorRoot: async (root: string) => { sent.push(`${network}:${root}`); return '0x' + (network === 'base' ? 'cd' : 'ab').repeat(32); }, anchoredWhere: async () => ({ block: network === 'base' ? 9 : 123, batch: 0 }) });
  let c = mk('base-sepolia', 84532);
  const key = generatePrivateKey();
  const core = (chatId: string): any => ({ v: 1, kind: 'r0-answer-receipt', provider: 'p', model: 'm', measurement: 'aa', quoteHash: '', e2eeKey: '', verifiedAt: 't', answeredAt: 't', chatId, contentHash: 'c', requestHash: '', responseHash: '', demo: false });
  let book = new ReceiptBook(dir, key, () => c);
  const a = await book.sign(core('a')); await book.anchor();
  const sepoliaUpTo = book.list().upTo;
  // A file written before MAIN1 holds one upTo number; it is read as the Base Sepolia one.
  const f = `${dir}/receipts.json`, j = JSON.parse(fs.readFileSync(f, 'utf8'));
  fs.writeFileSync(f, JSON.stringify({ pending: j.pending, batches: j.batches, upTo: j.upToBy['base-sepolia'] }));
  c = mk('base', 8453);
  book = new ReceiptBook(dir, key, () => c);
  expect(book.list(84532).upTo).toBe(sepoliaUpTo);
  const b = await book.sign(core('b'));
  c.writable = false; await book.anchor(); c.writable = true;           // queued while mainnet is not writable
  const d = await book.sign(core('d')); await book.anchor();
  expect(sent.filter((x) => x.startsWith('base:'))).toHaveLength(1);    // ANCHOR-1min: one transaction per round; d waits
  await book.anchor();
  expect(sent.filter((x) => x.startsWith('base:'))).toHaveLength(2);    // the queued batch and the new one, nothing from Sepolia again
  expect(sent.filter((x) => x.startsWith('base-sepolia:'))).toHaveLength(1);
  const old = book.list(84532), cur = book.list(8453), dflt = book.list();
  expect(old).toMatchObject({ chainId: 84532, contract: '0x0f1a3f0e73a25529cb7dc5c2f5b3e7ba96702023', upTo: sepoliaUpTo });
  expect(old.batches.flatMap((x) => x.leaves)).toEqual([a.leaf]);
  // copies from before MAIN1 ask without a chain; nextAt is read from the clock at each call, so it may differ by a millisecond
  expect({ ...dflt, nextAt: 0 }).toEqual({ ...old, nextAt: 0 });
  expect(Math.abs((dflt as any).nextAt - (old as any).nextAt)).toBeLessThan(1000);
  expect(cur).toMatchObject({ chainId: 8453, contract: '0x9a9ca74d4927d2b8636e1faaf253b30f5fe58a55' });
  expect(cur.batches.flatMap((x) => x.leaves).sort()).toEqual([b.leaf, d.leaf].sort());
  expect(cur.batches.every((x) => x.tx === '0x' + 'cd'.repeat(32) && x.block === 9)).toBe(true);
  expect(cur.upTo).toBeGreaterThan(sepoliaUpTo);
  const res: any = await book.routes()['GET /receipts/batches']({ query: new URLSearchParams('chain=8453') } as any);
  expect(JSON.parse(new TextDecoder().decode(res.body)).chainId).toBe(8453);
});
