// Review of 2026-12-21: r0's testnet key sends one transaction at a time, whoever asks.
import { describe, it, expect } from 'vitest';
import { inTurn, sendInTurn } from '../src/sendQueue.ts';
import { Chain } from '../src/chain.ts';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ANCHOR = '0x0000000000000000000000000000000000000001';

describe('one queue for the testnet key', () => {
  it('two chain objects and a payment never send while another transaction is open', async () => {
    let open = 0, most = 0; const order: string[] = [];
    const start = (n: string) => { order.push(n); open++; most = Math.max(most, open); };
    const mk = (n: string) => {
      const c = new Chain({ network: 'none', chainId: 84532, anchor: ANCHOR, note: '' });
      c.pub = { getBlock: async () => ({ baseFeePerGas: 1n }), waitForTransactionReceipt: async () => { await pause(10); open--; return {}; } };
      (c as any).wallet = { account: {}, writeContract: async () => { start(n); return '0xab'; } };
      return c;
    };
    const pay = sendInTurn(async () => { start('pay'); return '0xcd'; }, async () => { await pause(10); open--; });
    await Promise.all([mk('old').anchorRoot('0x01', 1), pay, mk('new').anchorRoot('0x02', 1)]);
    expect(await pay).toBe('0xcd');
    expect(order.sort()).toEqual(['new', 'old', 'pay']); expect(most).toBe(1);
  });
  it('the hash comes back before the transaction is mined, and a node that never answers does not hold the queue', async () => {
    const t = Date.now(); let next = 0;
    const h = await sendInTurn(async () => 'h', () => new Promise(() => {}), 60);
    expect(h).toBe('h'); expect(Date.now() - t).toBeLessThan(50);
    await inTurn(async () => { next = Date.now() - t; });
    expect(next).toBeGreaterThanOrEqual(55);
  });
  it('a refused send is reported and the next one goes on', async () => {
    await expect(sendInTurn(async () => { throw new Error('no gas'); }, async () => {})).rejects.toThrow('no gas');
    await expect(sendInTurn(async () => 1, async () => { throw new Error('reverted'); })).resolves.toBe(1);
    await expect(inTurn(async () => 2)).resolves.toBe(2);
  });
});
