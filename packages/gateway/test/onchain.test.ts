// Runs only when ANVIL_DEPLOYMENT points at a deployment on a live anvil fork (see scripts/anvil-fork.sh).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import type { Hex } from 'viem';
import { generatePrivateKey } from 'viem/accounts';
import { createPublicClient, http } from 'viem';
import { Chain, ANCHOR_ABI } from '../src/chain.ts';
import { ReceiptBook } from '../src/receipts.ts';
import { contentHash, newSalt, type ReceiptCore } from '../../attest/src/receipt.ts';

const depFile = process.env.ANVIL_DEPLOYMENT;
const rpc = process.env.ANVIL_RPC ?? 'http://127.0.0.1:18545';

describe.skipIf(!depFile)('onchain receipt anchoring (anvil fork of Base Sepolia)', () => {
  it('anchors a Merkle root and the contract confirms inclusion of each receipt', async () => {
    const dep = JSON.parse(fs.readFileSync(depFile!, 'utf8'));
    const pk = Object.fromEntries(fs.readFileSync(os.homedir() + '/work/.secrets/testnet.env', 'utf8').split('\n').filter(Boolean).map((l) => l.split('='))).TESTNET_PRIVATE_KEY as Hex;
    const chain = new Chain({ network: 'anvil-fork', chainId: 84532, rpc, registry: dep.registry, anchor: dep.anchor, note: 'test' }, pk);
    const book = new ReceiptBook(fs.mkdtempSync(os.tmpdir() + '/r0a-'), generatePrivateKey(), () => chain);
    const cores: ReceiptCore[] = [0, 1, 2, 3, 4].map((i) => ({ v: 1, kind: 'r0-answer-receipt', provider: 'near-ai', model: 'm', measurement: 'aa', quoteHash: 'bb', e2eeKey: 'cc', verifiedAt: 't', answeredAt: 't', chatId: 'id' + i, contentHash: contentHash(newSalt(), [{ role: 'user', content: 'q' + i }], 'a'), requestHash: 'r', responseHash: 's', demo: false }));
    const signed = await Promise.all(cores.map((c) => book.sign(c)));
    await book.anchor();
    const pub = createPublicClient({ transport: http(rpc) });
    for (const s of signed) {
      const p: any = book.proof(s.leaf);
      expect(p.status).toBe('anchored');
      expect(p.anchored.network).toBe('anvil-fork');
      expect(await pub.readContract({ address: dep.anchor, abi: ANCHOR_ABI, functionName: 'isIncluded', args: [s.receiptHash as Hex, p.proof, p.root] })).toBe(true);
    }
    const p0: any = book.proof(signed[0].leaf);
    expect(await pub.readContract({ address: dep.anchor, abi: ANCHOR_ABI, functionName: 'isIncluded', args: [signed[1].receiptHash as Hex, p0.proof, p0.root] })).toBe(false);
  }, 60_000);
});
