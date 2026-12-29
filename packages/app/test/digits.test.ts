// NIGHT-50b: amounts typed with a phone keyboard's own digits (Arabic, Persian, Hindi, Bengali) or a full-width input
// method read as the same number in every amount field and typed order.
import { describe, expect, test } from 'vitest';
import { latinDigits } from '../src/lib/digits.ts';
import { parseAmount } from '../src/lib/sendFunds.ts';
import { parseIntent, thousands } from '../src/lib/swap.ts';
import { parseOrder, finish } from '../src/lib/tradeOrder.ts';

describe('latinDigits', () => {
  test('every digit block and mark', () => {
    expect(latinDigits('٠١٢٣٤٥٦٧٨٩')).toBe('0123456789');
    expect(latinDigits('۰۱۲۳۴۵۶۷۸۹')).toBe('0123456789');
    expect(latinDigits('०१२३४५६७८९')).toBe('0123456789');
    expect(latinDigits('০১২৩৪৫৬৭৮৯')).toBe('0123456789');
    expect(latinDigits('０１２３４５６７８９')).toBe('0123456789');
    expect(latinDigits('١٢٫٥ ١٬٠٠٠ ١٢،٥ １２．５ １，０００ ５０％ ٥٠٪')).toBe('12.5 1,000 12,5 12.5 1,000 50% 50%');
  });
  test('other text unchanged', () => {
    for (const s of ['swap 0.5 ETH to USDC', 'مرحبا', 'こんにちは', 'ETH', '']) expect(latinDigits(s)).toBe(s);
  });
});

describe('amount fields', () => {
  test('Send amount', () => {
    expect(parseAmount('٠٫٥', 6)).toBe(500000n);
    expect(parseAmount('۱۲٫۵', 6)).toBe(12500000n);
    expect(parseAmount('１２．５', 6)).toBe(12500000n);
    expect(parseAmount('१०', 6)).toBe(10000000n);
    expect(parseAmount('١٢،٥', 6)).toBe(12500000n);
    expect(() => parseAmount('١٬٠٠٠', 6)).toThrow(/1000 or as 1\.000/);
  });
  test('typed orders', () => {
    const o = parseOrder('swap ١٠ USDC to ETH');
    expect(o?.kind).toBe('order');
    expect(o && o.kind === 'order' && o.intent.amount).toBe('10');
    expect(parseOrder('buy ٠٫٥ ETH with USDC')?.kind).toBe('order');
    expect(parseOrder('swap １０ USDC to ETH')?.kind).toBe('order');
    expect(parseIntent('swap ۱۰ USDC to ETH')).toMatchObject({ intent: { amount: '10', amountIn: 10000000n } });
    expect(thousands('١٬٠٠٠')).toBe(true);
  });
  test('the amount asked for by the fill-in chip', () => {
    const o = finish({ side: 'buy', net: 'base-sepolia', pay: 'USDC', receive: 'ETH', amount: '١٠' });
    expect(o).toMatchObject({ kind: 'order', intent: { amount: '10', amountIn: 10000000n } });
  });
});
