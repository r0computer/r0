// REVIEW-B: the receipt sheet learns "goes on Base in about a minute" / "on Base since ..." from the public lists only.
import { describe, it, expect } from 'vitest';
import { leafOf, receiptHash, type Receipt } from '../../attest/src/receipt.ts';
import { listState, listWords } from '../src/lib/receiptBase.ts';

const now = Date.parse('2026-12-28T02:00:20Z');
const receipt = (answeredAt: string): Receipt => {
  const core: any = { v: 1, kind: 'r0-answer-receipt', provider: 'p', model: 'm', measurement: 'aa', quoteHash: '', e2eeKey: '', verifiedAt: answeredAt, answeredAt, chatId: 'c', contentHash: 'c', requestHash: '', responseHash: '', demo: false };
  return { format: 2, core, receiptHash: receiptHash(core), r0: { signer: '0x', signature: '0x' } } as any;
};
const list = (chainId: number, batches: any[], upTo = now - 20_000) => ({ v: 1, chainId, contract: '0x', upTo, nextAt: Date.parse('2026-12-28T02:01:00Z'), every: 60_000, batches });

describe('REVIEW-B: receipt sheet, Base state without a tap', () => {
  it('asks for both whole lists, never for the receipt, and says when it goes on Base', async () => {
    const r = receipt('2026-12-28T02:00:10Z'), asked: number[] = [];
    const s = await listState(r, async (id) => { asked.push(id); return list(id, []); }, now);
    expect(asked.sort()).toEqual([8453, 84532]);
    expect(s).toEqual({ state: 'pending', nextAt: Date.parse('2026-12-28T02:01:00Z') });
    expect(listWords(s, now)).toBe('Goes on Base in about a minute');
    expect(listWords({ state: 'pending', nextAt: now + 53 * 60_000 }, now)).toBe('Goes on Base in about 53 min');
  });
  it('once its batch is in the list: on Base since the time r0 gives, with the transaction', async () => {
    const r = receipt('2026-12-28T01:46:27Z'), tx = '0x' + '0d'.repeat(32);
    const s = await listState(r, async (id) => list(id, id === 8453 ? [{ leaves: [leafOf(receiptHash(r.core))], tx, block: 76160333, batch: 161, at: 1798422450 }] : []), now);
    expect(s).toEqual({ state: 'listed', chainId: 8453, tx, batch: 161, at: 1798422450 });
    expect(listWords(s)).toBe('On Base since 28 Dec 2026, 01:47 UTC');
    expect(listWords({ state: 'listed', chainId: 8453, tx, batch: 12 })).toBe('On Base, batch 12');
  });
  it('says nothing when the lists cannot be read or the receipt should be there and is not', async () => {
    expect(await listState(receipt('2026-12-28T02:00:10Z'), async () => { throw new Error('down'); }, now)).toEqual({ state: 'unknown' });
    expect(await listState(receipt('2026-12-27T10:00:00Z'), async (id) => list(id, []), now)).toEqual({ state: 'unknown' });
    expect(listWords({ state: 'unknown' })).toBeUndefined();
  });
});
