// NIGHT-2am: an address that is a smart wallet (a contract, such as a Safe) on Ethereum but has nothing on Base, often
// what an ENS name points to: a transfer on Base can be lost for good, and Send said nothing.
import { describe, it, expect } from 'vitest';
import { resolveRecipient, ETH_ONLY_CONTRACT } from '../src/lib/sendFunds.ts';

const ADDR = '0x' + '5afe'.repeat(10);
const SAFE_CODE = '0x608060405273ffffffffffffffffffffffffffffffffffffffff600054167fa619486e';
const DELEGATED = '0xef0100' + '11'.repeat(20);
const reader = (code: { base: string; ethereum: string }) => (async (chain: string, calls: { method: string }[]) =>
  calls.map((c) => ({ result: c.method === 'eth_getCode' ? code[chain as 'base' | 'ethereum'] : '0x' }))) as any;

describe('NIGHT-2am: a smart wallet that exists only on Ethereum', () => {
  it('a contract on Ethereum with nothing on Base gets the warning first', async () => {
    const r = await resolveRecipient(reader({ base: '0x', ethereum: SAFE_CODE }), ADDR, []);
    expect(r.notes[0]).toBe(ETH_ONLY_CONTRACT);
    expect(r.notes[0]).toMatch(/^Careful: .*may be lost for good\. Send only if the recipient confirms that this address receives on Base\.$/);
    expect(r.block).toBeUndefined(); // the user decides and signs; some smart wallets do appear on Base at first use
  });
  it('no warning for a plain wallet, a wallet delegated with EIP-7702, or a wallet that exists on Base', async () => {
    for (const code of [{ base: '0x', ethereum: '0x' }, { base: '0x', ethereum: DELEGATED }, { base: SAFE_CODE, ethereum: SAFE_CODE }]) {
      const r = await resolveRecipient(reader(code), ADDR, []);
      expect(r.notes).not.toContain(ETH_ONLY_CONTRACT);
    }
  });
  it('an Ethereum read that fails adds nothing and does not stop the send', async () => {
    const half = (async (chain: string, calls: { method: string }[]) => { if (chain === 'ethereum') throw new Error('down'); return calls.map(() => ({ result: '0x' })); }) as any;
    const r = await resolveRecipient(half, ADDR, []);
    expect(r.notes).not.toContain(ETH_ONLY_CONTRACT);
  });
});
