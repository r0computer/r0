// NIGHT-2y: "All" on the Send form: the whole balance, less what the fee needs for ETH, at most 99 USD's worth.
import { describe, it, expect } from 'vitest';
import { encodeFunctionResult, parseAbi } from 'viem';
import { wholeAmount } from '../src/lib/sendFunds.ts';
import type { Reader } from '../src/lib/walletInsight.ts';

const AGG = parseAbi(['function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)']);
const feed = (usd: number) => encodeFunctionResult({ abi: AGG, functionName: 'latestRoundData', result: [1n, BigInt(Math.round(usd * 1e8)), 0n, BigInt(Math.floor(Date.now() / 1000) - 60), 1n] });
const ETH_FEED = '0x71041dddad3595f9ced3dccfbe3d1f4b0a16bb70', USDC_FEED = '0x7e860098f58bbfc8648a4311b374b1d669a2bc6b', USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const node = (o: { eth?: bigint | null; usdc?: bigint }): Reader => async (_c, calls) => calls.map((c: any) => {
  if (c.method === 'eth_getBalance') return o.eth === null ? { error: 'down' } : { result: '0x' + (o.eth ?? 0n).toString(16) };
  if (c.method === 'eth_call') {
    const t = c.params[0].to.toLowerCase();
    if (t === ETH_FEED) return { result: feed(3000) };
    if (t === USDC_FEED) return { result: feed(1) };
    if (t === USDC) return { result: '0x' + (o.usdc ?? 0n).toString(16) };
  }
  return { error: 'unexpected ' + c.method };
});
const ME = '0x' + '11'.repeat(20);

describe('NIGHT-2y: whole balance', () => {
  it('USDC under the limit: all of it', async () => {
    expect(await wholeAmount(node({ usdc: 42_123_456n }), 'USDC', ME)).toEqual({ amount: 42_123_456n, note: 'Your whole balance: 42.123456 USDC.' });
  });
  it('ETH: less the fee reserve', async () => {
    const w = await wholeAmount(node({ eth: 10n ** 16n }), 'ETH', ME); // 0.01 ETH, 30 USD
    expect(w.amount).toBe(10n ** 16n - 50_000_000_000_000n);
    expect(w.note).toBe('Your whole balance, 0.01 ETH, less 0.00005 ETH kept for the network fee.');
  });
  it('above the limit: at most 99 USD, rounded down', async () => {
    const u = await wholeAmount(node({ usdc: 500_000_000n }), 'USDC', ME);
    expect(u.amount).toBe(99_000_000n);
    expect(u.note).toMatch(/^Your whole balance is 500 USDC, about 500 USD; r0 sends at most 100 USD at a time, so the amount is set to 99 USDC \(about 99 USD\)\.$/);
    const e = await wholeAmount(node({ eth: 10n ** 18n }), 'ETH', ME); // 1 ETH = 3000 USD
    expect(e.amount).toBe(33_000_000_000_000_000n); // 0.033 ETH = 99 USD
    expect(Number(e.amount) / 1e18 * 3000).toBeLessThanOrEqual(99);
  });
  it('nothing to send, or unreadable', async () => {
    await expect(wholeAmount(node({ usdc: 0n }), 'USDC', ME)).rejects.toThrow('This wallet holds no USDC on Base.');
    await expect(wholeAmount(node({ eth: 40_000_000_000_000n }), 'ETH', ME)).rejects.toThrow(/holds 0\.00004 ETH on Base, not more than r0 keeps back for the network fee \(0\.00005 ETH\)/);
    await expect(wholeAmount(node({ eth: null }), 'ETH', ME)).rejects.toThrow(/could not be read/);
  });
});
