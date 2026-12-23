// W-trade-easy: the short trade card. Amounts have at most 5 significant digits (a minimum rounded down, a maximum up),
// the fee is in dollars at Base's own ETH price, and the network is named.
import { describe, expect, it } from 'vitest';
import { encodeFunctionResult, parseAbi } from 'viem';
import { sig, cardSummary, buildPlan, ethUsd, NETS, type Quote, type Reader } from '../src/lib/swap.ts';

const OWNER = '0x1111111111111111111111111111111111111111';
const usdcToEth = (o: Partial<Quote> = {}): Quote => ({
  intent: { pay: 'USDC', receive: 'ETH', amount: '100', amountIn: 100_000_000n }, fee: 500,
  amountOut: 5_134_567_890_123_456n, gasUnits: 120_000n, gasPrice: 1_000_000n, allowance: 0n, balance: 10n ** 9n, at: 'now', ...o,
});

describe('W-trade-easy short numbers', () => {
  it('keeps at most 5 significant digits, never shows a minimum higher or a maximum lower than it is', () => {
    expect(sig(5_134_567_890_123_456n, 18)).toBe('0.0051346');
    expect(sig(5_134_567_890_123_456n, 18, 'down')).toBe('0.0051345');
    expect(sig(5_134_501_000_000_000n, 18, 'up')).toBe('0.0051346');
    expect(sig(5_130_000_000_000_000n, 18)).toBe('0.00513');
    expect(sig(100_000_000n, 6)).toBe('100');
    expect(sig(123_456_789_000n, 6)).toBe('123460');
    expect(sig(123_456_789_000n, 6, 'down')).toBe('123450');
    expect(sig(42n, 6)).toBe('0.000042');
    expect(sig(0n, 18)).toBe('0');
    expect(sig(99_999_9n, 6, 'up')).toBe('1'); // 0.999999 rounded up to 5 digits
  });
});

describe('W-trade-easy short card', () => {
  it('big line, at least, fee in dollars, network', () => {
    const q = usdcToEth(), plan = buildPlan(q, OWNER, 50);
    const c = cardSummary(q, plan, 3000);
    expect(c.big).toBe('100 USDC -> about 0.0051346 ETH');
    expect(c.bound).toBe('at least 0.0051088 ETH'); // 0.005108896... rounded down
    expect(c.fee).toBe('fee under $0.01'); // 170,000 gas x 0.001 gwei x 3000 USD
    expect(c.net).toBe('Base Sepolia test');
    expect(cardSummary(usdcToEth({ gasPrice: 10n ** 11n }), plan, 3000).fee).toBe('fee about $51.00');
    expect(cardSummary(usdcToEth({ gasPrice: 10n ** 13n }), plan, 3000).fee).toBe('fee about $5,100');
    expect(cardSummary(usdcToEth({ gasPrice: 2n * 10n ** 7n }), plan, 3000).fee).toBe('fee about $0.01');
    expect(cardSummary(q, plan).fee).toBe('fee about 0.00000017 test ETH'); // no dollar price: the ETH amount
    expect(cardSummary(usdcToEth({ gasPrice: undefined }), plan, 3000).fee).toBe('fee unknown');
  });
  it('exact output: about what you pay, exactly what you get, at most', () => {
    const q: Quote = { intent: { pay: 'USDC', receive: 'ETH', amount: '386.123456', amountIn: 386_123_456n, out: 10n ** 17n }, fee: 500, amountOut: 10n ** 17n, gasUnits: 130_000n, gasPrice: 1_000_000n, allowance: 0n, at: 'now' };
    const plan = buildPlan(q, OWNER, 50), c = cardSummary(q, plan, 3000);
    expect(c.big).toBe('about 386.12 USDC -> 0.1 ETH');
    expect(c.bound).toBe('at most 388.06 USDC'); // 388.054073... rounded up
  });
  it('mainnet card names Base', () => {
    const q = usdcToEth({ intent: { pay: 'USDC', receive: 'ETH', amount: '100', amountIn: 100_000_000n, net: 'base' } });
    expect(cardSummary(q, buildPlan(q, OWNER, 50), 3000).net).toBe('Base');
  });
});

describe('W-trade-easy ETH price for the fee', () => {
  const Q = parseAbi(['function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160 sqrtPriceX96After,uint32 initializedTicksCrossed,uint256 gasEstimate)']);
  it('reads Base mainnet pools (never the test pools), without any address', async () => {
    const seen: { chain: string; body: string }[] = [];
    const read: Reader = async (chain, calls) => {
      seen.push({ chain, body: JSON.stringify(calls) });
      return calls.map((c) => c.method === 'eth_gasPrice' ? { result: '0x1' } : (c.params as any)[0].to === NETS.base.quoter ? { result: encodeFunctionResult({ abi: Q, functionName: 'quoteExactInputSingle', result: [31_234_560n, 0n, 1, 100_000n] }) } : { error: 'x' });
    };
    expect(await ethUsd(read)).toBeCloseTo(3123.456, 3);
    expect(seen.every((x) => x.chain === 'base')).toBe(true);
    expect(seen).toHaveLength(1);
    expect(await ethUsd(async () => { throw new Error('relay down'); })).toBeUndefined();
    const at = (out: bigint): Reader => async (_c, calls) => calls.map((c) => c.method === 'eth_gasPrice' ? { result: '0x1' } : { result: encodeFunctionResult({ abi: Q, functionName: 'quoteExactInputSingle', result: [out, 0n, 1, 1n] }) });
    expect(await ethUsd(at(10n))).toBeUndefined(); // 0.001 USD per ETH: a broken read
    expect(await ethUsd(at(10n ** 15n))).toBeUndefined(); // 1e11 USD per ETH: a broken read
  });
});
