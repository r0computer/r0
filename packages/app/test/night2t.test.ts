// NIGHT-2t: the send review card shows the amount in dollars and the limit before the address is compared.
import { describe, it, expect } from 'vitest';
import { usdText } from '../src/ui/SendForm.tsx';

describe('NIGHT-2t: dollar value on the send review', () => {
  it('two decimals under 10 USD, whole dollars above', () => {
    expect(usdText(0.034)).toBe('0.03'); expect(usdText(9.996)).toBe('10.00'); expect(usdText(30)).toBe('30');
    expect(usdText(150.4)).toBe('150'); expect(usdText(12345.6)).toBe('12,346');
  });
});
