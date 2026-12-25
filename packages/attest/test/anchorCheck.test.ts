import { describe, it, expect } from 'vitest';
import { ANCHOR_CHAINS, ANCHORED_AT, ROOT_ANCHORED, anchorWords, buildTree, checkAnchor, type AnchorList } from '../src/anchorCheck.ts';
import { contentHash, leafOf, newSalt, reasoningHash, receiptHash, verifyProof, type Receipt } from '../src/receipt.ts';
import { verifyReceiptLocal } from '../src/receiptCheck.ts';
import { bytesToHex } from '../src/bytes.ts';

const NOW = Date.parse('2026-12-21T13:20:00Z'), UPTO = Date.parse('2026-12-21T13:00:00Z');
const w = (n: number) => '0x' + n.toString(16).padStart(64, '0');
function receipt(i: number, answeredAt = '2026-12-21T12:10:00.000Z', extra: Partial<Receipt> = {}): Receipt {
  const salt = newSalt(), messages = [{ role: 'user', content: 'question ' + i }], answer = 'answer ' + i, reasoning = 'because ' + i;
  const core: any = { v: 1, kind: 'r0-answer-receipt', provider: 'near-ai', model: 'm', measurement: 'aa', quoteHash: '', e2eeKey: '', verifiedAt: answeredAt, answeredAt, chatId: 'c' + i, contentHash: contentHash(salt, messages, answer), reasoningHash: reasoningHash(salt, reasoning), requestHash: '', responseHash: '', demo: false };
  return { format: 2, core, receiptHash: receiptHash(core), r0: { signer: '0x', signature: '0x' }, salt: bytesToHex(salt), content: { messages, answer, reasoning }, ...extra };
}
const leaf = (r: Receipt) => leafOf(receiptHash(r.core));
/** A chain that holds the given batches, and r0's list of them; the other chain r0 uses has an empty list (MAIN1). */
function world(batches: Receipt[][], chainId = 84532) {
  const sets = batches.map((b) => b.map(leaf)), asked: string[] = [];
  const CONTRACT = ANCHOR_CHAINS[chainId].contract, other = chainId === 84532 ? 8453 : 84532;
  const list: AnchorList = { v: 1, chainId, contract: CONTRACT, upTo: UPTO, nextAt: Date.parse('2026-12-21T14:00:00Z'), batches: sets.map((leaves, i) => ({ leaves, tx: w(500 + i), block: 7000 + i })) };
  const empty: AnchorList = { v: 1, chainId: other, contract: ANCHOR_CHAINS[other].contract, upTo: UPTO, nextAt: list.nextAt, batches: [] };
  const roots = sets.map((s) => buildTree(s).root);
  const s = {
    now: () => NOW, asked, listed: 0, l: list as unknown, e: empty as unknown,
    list: async (id: number) => { s.listed++; return id === chainId ? s.l : s.e; },
    rpc: async (method: string, params: any[], id: number) => {
      asked.push(JSON.stringify([method, params]));
      const to = String(params[0].to ?? params[0].address).toLowerCase();
      if (id !== chainId) throw new Error('the other chain was asked');
      if (to !== CONTRACT) throw new Error('another contract was asked');
      if (method === 'eth_call') { expect(params[0].data.slice(0, 10)).toBe(ANCHORED_AT); return w(roots.includes('0x' + params[0].data.slice(10)) ? 1797851000 : 0); }
      const i = roots.indexOf(params[0].topics[2]);
      return i >= 0 && Number(params[0].fromBlock) === 7000 + i ? [{ address: CONTRACT, topics: [ROOT_ANCHORED, w(i), roots[i]], blockNumber: w(7000 + i), transactionHash: w(500 + i) }] : [];
    },
  };
  return s;
}

describe('receipt against the chain (X2)', () => {
  const all = Array.from({ length: 11 }, (_, i) => receipt(i)), s = () => world([all.slice(0, 3), all.slice(3), []].slice(0, 2));

  it('a good receipt: batch and block from the event, the proof can be saved and needs no list afterwards', async () => {
    for (const [i, r] of all.entries()) {
      const x = s(), o = await checkAnchor(r, x);
      expect(o).toMatchObject({ state: 'anchored', batch: i < 3 ? 0 : 1, block: i < 3 ? 7000 : 7001 });
      if (o.state !== 'anchored') throw new Error();
      expect(verifyProof(leaf(r), o.proof.proof, o.proof.root)).toBe(true);
      const y = s(), again = await checkAnchor(JSON.parse(JSON.stringify({ ...r, anchor: o.proof, salt: undefined, content: undefined })), y);
      expect(again).toMatchObject({ state: 'anchored', batch: o.batch }); expect(y.listed).toBe(0);
      expect(anchorWords(o).title).toBe(`Anchored on Base Sepolia in batch ${o.batch}, block ${i < 3 ? '7,000' : '7,001'}`);
    }
  });
  it('no request says which receipt is checked', async () => {
    const x = s(); await checkAnchor(all[5], x);
    const sent = x.asked.join(' ').toLowerCase();
    for (const secret of [leaf(all[5]), all[5].receiptHash, all[5].core.contentHash, all[5].salt!]) expect(sent).not.toContain(secret.replace(/^0x/, ''));
  });
  it('a changed receipt never matches', async () => {
    const good = all[4], c = (p: Partial<Receipt['core']>) => ({ ...good, core: { ...good.core, ...p } }), fix = (r: Receipt) => ({ ...r, receiptHash: receiptHash(r.core) });
    const saved = ((await checkAnchor(good, s())) as any).proof;
    const cases: [Receipt, RegExp][] = [
      [c({ model: 'other' }), /changed after r0 signed/],
      [fix(c({ model: 'other', answeredAt: '2026-12-19T12:10:00.000Z' })), /no batch contains it/],                                    // hash corrected by the forger too
      [{ ...fix(c({ model: 'other' })), anchor: saved }, /does not lead from this receipt/],
      [{ ...good, content: { ...good.content!, answer: 'something else' } }, /conversation in this file/],
      [{ ...good, content: { ...good.content!, reasoning: undefined } }, /reasoning in this file/],
      [{ ...good, anchor: { ...saved, proof: [w(1), ...saved.proof.slice(1)] } }, /does not lead/],
      [{ ...good, anchor: { ...saved, proof: 'x' } as any }, /damaged/],
      [{ ...good, anchor: { ...saved, v: 9 } as any }, /damaged/],
    ];
    // NIGHT-4h: a file that contradicts itself is "This file was changed" (the chain was not read); the others are chain facts
    const fileLevel = [/changed after r0 signed/, /conversation in this file/, /reasoning in this file/];
    for (const [r, why] of cases) {
      const o = await checkAnchor(r, s()); expect(o.state).toBe('mismatch'); expect((o as any).why).toMatch(why);
      const own = fileLevel.some((x) => String(x) === String(why));
      expect(!!(o as any).file, String(why)).toBe(own);
      expect(anchorWords(o).title).toBe(own ? 'This file was changed' : 'Does not match the chain');
      if (own) expect(anchorWords(o).text).toMatch(/A changed file cannot match the chain, so the chain was not read\.$/);
    }
  });
  it('content that cannot be checked is never called unchanged (review 2026-12-21)', async () => {
    const good = all[4], forged = { ...good.content!, answer: 'something else' };
    for (const r of [{ ...good, salt: undefined, content: forged }, { ...good, salt: undefined, receiptHash: undefined as any, content: forged }]) {
      expect(await checkAnchor(r, s())).toMatchObject({ state: 'mismatch', why: expect.stringMatching(/salt/) });
      expect((await verifyReceiptLocal({ ...r, r0: { signer: '0x' + '33'.repeat(20), signature: '0x' } })).find((x) => x.id === 'content')?.status).toBe('fail');
    }
    // a receipt that does not cover reasoning, with reasoning put into the file
    const old = receipt(90); delete (old.core as any).reasoningHash; old.receiptHash = receiptHash(old.core);
    const o = await checkAnchor(old, world([[old]])); expect(o).toMatchObject({ state: 'anchored', uncovered: true }); expect(anchorWords(o).text).toMatch(/not covered/);
    expect(await checkAnchor({ ...old, content: { ...old.content!, reasoning: undefined } }, world([[old]]))).not.toHaveProperty('uncovered');
  });
  it('a transaction only the file names is not shown', async () => {
    const saved = ((await checkAnchor(all[4], s())) as any).proof, o: any = await checkAnchor({ ...all[4], anchor: { ...saved, block: 1, tx: w(666) } }, s());
    expect(o.state).toBe('anchored'); expect(o.proof.tx).toBeUndefined();
  });
  it('a slow clock does not make a new receipt look false', async () => {
    const o = await checkAnchor(receipt(91, '2026-12-21T12:45:00.000Z'), s()); // answered after the round, clock 15 min slow
    expect(o.state).toBe('unknown'); expect(anchorWords(o).text).toMatch(/clock/);
  });
  it('a batch that is only in the file or only in the list of r0 does not count, whatever contract they name', async () => {
    const made = receipt(77), o = await checkAnchor({ ...made, anchor: { v: 1, chainId: 84532, contract: '0x' + '66'.repeat(20), root: leaf(made), proof: [] } }, s());
    expect(o).toMatchObject({ state: 'mismatch', why: expect.stringMatching(/does not hold the batch this file names/) });
    const x = s(); (x.l as AnchorList).batches.push({ leaves: [leaf(made)], tx: w(1) });
    expect(await checkAnchor(made, x)).toMatchObject({ state: 'mismatch', why: expect.stringMatching(/r0's list names/) });
  });
  it('a new receipt is pending, with the minutes to the next round', async () => {
    const o = await checkAnchor(receipt(50, '2026-12-21T13:15:00.000Z'), s());
    expect(o).toEqual({ state: 'pending', minutes: 40 }); expect(anchorWords(o).title).toBe('Not anchored yet (next batch in about 40 min)');
    const late = s(); (late.l as AnchorList).nextAt = (late.e as AnchorList).nextAt = NOW - 5000; // a round is due right now
    expect(await checkAnchor(receipt(51, '2026-12-21T13:15:00.000Z'), late)).toEqual({ state: 'pending', minutes: 1 });
    expect(await checkAnchor(receipt(52, '2026-12-21T12:55:00.000Z'), s())).toMatchObject({ state: 'pending' }); // clock a little off
  });
  it('trouble with the network is not a verdict; old receipts say so', async () => {
    const none = { ...s(), list: async () => { throw new Error('offline'); } };
    expect((await checkAnchor(all[1], none)).state).toBe('unknown');
    const old = { ...all[1], format: undefined };
    expect(anchorWords(await checkAnchor(old, none)).title).toBe('Issued before proofs');
    expect((await checkAnchor(old, s())).state).toBe('anchored'); // the list covers old receipts as well
    expect((await checkAnchor(all[1], { ...s(), rpc: async () => { throw new Error('429'); } })).state).toBe('unknown');
    const x = s(), rpc = x.rpc; x.rpc = async (m, p, id) => { if (m === 'eth_getLogs') throw new Error('busy'); return rpc(m, p, id); };
    const o = await checkAnchor(all[1], x); expect(o.state).toBe('anchored'); expect(anchorWords(o).title).toBe('Anchored on Base Sepolia');
    for (const bad of [null, {}, { v: 2 }, { v: 1, upTo: 1, nextAt: 1, batches: [{ leaves: ['x'], tx: w(1) }] }]) expect((await checkAnchor(all[1], { ...s(), list: async () => bad })).state).toBe('unknown');
    await expect(checkAnchor({} as any, s())).rejects.toThrow(/not an r0 receipt/);
  });
  it('MAIN1: receipts on Base mainnet and on Base Sepolia are both found; each is read on its own chain only', async () => {
    const main = Array.from({ length: 5 }, (_, i) => receipt(200 + i));
    for (const r of main) {
      const x = world([main.slice(0, 2), main.slice(2)], 8453), o = await checkAnchor(r, x);
      expect(o).toMatchObject({ state: 'anchored', chainId: 8453, proof: { chainId: 8453, contract: ANCHOR_CHAINS[8453].contract } });
      expect(anchorWords(o).title).toMatch(/^Anchored on Base in batch/);
      expect(anchorWords(o).text).toMatch(/stored on Base on /);
      // the saved proof needs no list and goes to the mainnet contract
      const y = world([main.slice(0, 2), main.slice(2)], 8453);
      expect(await checkAnchor({ ...r, anchor: (o as any).proof }, y)).toMatchObject({ state: 'anchored', chainId: 8453 }); expect(y.listed).toBe(0);
      // a mainnet proof is not accepted by the Sepolia contract
      expect((await checkAnchor({ ...r, anchor: { ...(o as any).proof, chainId: 84532 } }, world([main], 84532))).state).toBe('mismatch');
    }
    // A chain r0 never used is refused as damaged.
    const o = await checkAnchor(main[0], world([main], 8453));
    expect(await checkAnchor({ ...main[0], anchor: { ...(o as any).proof, chainId: 1 } }, world([main], 8453))).toMatchObject({ state: 'mismatch', why: expect.stringMatching(/damaged/) });
    // Both lists are always read, so asking reveals nothing about which chain holds it.
    const x = world([main], 8453); await checkAnchor(main[0], x); expect(x.listed).toBe(2);
    // One list missing: no verdict about absence.
    const half = world([main], 8453); half.e = null;
    expect((await checkAnchor(receipt(300, '2026-12-19T12:00:00.000Z'), half)).state).toBe('unknown');
    expect((await checkAnchor(main[1], half)).state).toBe('anchored'); // found in the list that could be read
  });
});
