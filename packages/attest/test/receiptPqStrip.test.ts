// U-pqstrip: a receipt that must be newer than r0's post-quantum signature cannot drop it and still pass.
import { describe, it, expect } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import { receiptHash, type ReceiptCore } from '../src/receipt.ts';
import { verifyReceiptLocal, pqExpected } from '../src/receiptCheck.ts';
import { pqKeypair, pqSign, pqKeyId } from '../src/pqsig.ts';

const account = privateKeyToAccount(('0x' + '42'.repeat(32)) as `0x${string}`);
const pq = pqKeypair(new Uint8Array(32).fill(7));

const base = (over: Partial<ReceiptCore> = {}): ReceiptCore => ({ v: 1, kind: 'r0-answer-receipt', provider: 'p', model: 'm', measurement: 'm', quoteHash: '', e2eeKey: 'ab',
  verifiedAt: '2026-12-21T10:00:00Z', answeredAt: '2026-12-21T10:00:01Z', chatId: '', contentHash: 'c'.repeat(64), requestHash: '', responseHash: '', demo: false, ...over });

async function signed(core: ReceiptCore, withPq: boolean) {
  const rh = receiptHash(core);
  const signature = await account.signMessage({ message: { raw: rh as `0x${string}` } });
  return { core, receiptHash: rh, r0: { signer: account.address, signature }, ...(withPq ? { r0pq: pqSign(rh, pq) } : {}) } as any;
}
const pqCheck = async (r: any) => (await verifyReceiptLocal(r, account.address, pqKeyId(pq.publicKey))).find((c) => c.id === 'r0pq')!;

describe('post-quantum signature cannot be stripped from a newer receipt', () => {
  it('a full receipt passes; the same receipt with the ML-DSA signature removed fails', async () => {
    const core = base();
    expect((await pqCheck(await signed(core, true))).status).toBe('pass');
    const stripped = await signed(core, false);
    expect((await verifyReceiptLocal(stripped, account.address)).find((c) => c.id === 'r0sig')!.status).toBe('pass'); // ECDSA alone still fine
    const c = await pqCheck(stripped);
    expect(c.status).toBe('fail');
    expect(c.detail).toMatch(/removed/);
  });
  it('backdating does not help when the receipt has a field newer than the signature', async () => {
    const old = { answeredAt: '2026-12-18T10:00:00Z', verifiedAt: '2026-12-18T10:00:00Z' };
    expect((await pqCheck(await signed(base({ ...old, checked: { state: 'verified', checks: 'report:pass' } }), false))).status).toBe('fail');
    expect((await pqCheck(await signed(base({ ...old, reasoningHash: 'd'.repeat(64) }), false))).status).toBe('fail');
  });
  it('a receipt from before the signature existed is still only skipped', async () => {
    const c = await pqCheck(await signed(base({ answeredAt: '2026-12-19T12:00:00Z', verifiedAt: '2026-12-19T12:00:00Z' }), false));
    expect(c.status).toBe('skip');
    expect(pqExpected(base({ answeredAt: 'not a date' }))).toBe(true); // SA-receiptfile: unreadable dates count as new
    expect(pqExpected(base({ answeredAt: '2026-12-20T00:00:00Z' }))).toBe(true);
  });
});
