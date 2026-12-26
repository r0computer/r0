// NIGHT-2x: a USDC send with no ETH on Base for the network fee is stopped before the wallet opens.
import { describe, it, expect } from 'vitest';
import { ethForFee, feeShortText, USDC_SEND_GAS } from '../src/lib/sendFunds.ts';
import type { Reader } from '../src/lib/walletInsight.ts';

const reader = (bal: unknown, price: unknown): Reader => async (_c, calls) => calls.map((c: any) =>
  c.method === 'eth_getBalance' ? (bal === null ? { error: 'down' } : { result: bal }) : price === null ? { error: 'no' } : { result: price });

describe('NIGHT-2x: ETH for the fee of a USDC send', () => {
  it('fee from the gas price; 1 wei when the price cannot be read; unknown when the balance cannot', async () => {
    expect(await ethForFee(reader('0x0', '0x4c4b40'), '0x1')).toEqual({ have: 0n, need: 5_000_000n * USDC_SEND_GAS });
    expect(await ethForFee(reader('0x10', null), '0x1')).toEqual({ have: 16n, need: 1n });
    expect(await ethForFee(reader(null, '0x1'), '0x1')).toBeUndefined();
    expect(await ethForFee(reader('nonsense', '0x1'), '0x1')).toBeUndefined();
  });
  it('says what to do and that nothing was sent', () => {
    expect(feeShortText({ have: 0n, need: 1n })).toMatch(/^Your wallet holds no ETH on Base, .*Nothing was sent\. Put a little ETH on Base in this wallet first/);
    expect(feeShortText({ have: 10n ** 9n, need: 5n * 10n ** 11n })).toMatch(/holds 0\.000000001 ETH on Base, less than the network fee for a USDC send \(up to 0\.0000005 ETH at today's price\)/);
  });
});
