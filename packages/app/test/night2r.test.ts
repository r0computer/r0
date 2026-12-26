// NIGHT-2r: send amounts typed on a comma decimal keypad.
import { describe, it, expect } from 'vitest';
import { parseAmount } from '../src/lib/sendFunds.ts';

describe('NIGHT-2r: comma decimal mark in send amounts', () => {
  it('reads one comma with no dot as the decimal mark', () => {
    expect(parseAmount('0,5', 6)).toBe(500_000n);
    expect(parseAmount('12,25', 6)).toBe(12_250_000n);
    expect(parseAmount(' 0,01 ', 18)).toBe(10n ** 16n);
    expect(parseAmount('150,0', 6)).toBe(150_000_000n);
  });
  it('asks about a comma that could be a thousands separator', () => {
    for (const s of ['1,000', '25,500', '999,999']) expect(() => parseAmount(s, 6), s).toThrow(/meant as \d+ or as \d+\.\d{3}\?/);
    expect(() => parseAmount('1,500', 6)).toThrow('Is 1,500 meant as 1500 or as 1.500? Type it without the comma (1500) or with a dot (1.500).');
    // a leading zero cannot be a thousands group, so 0,500 is a half
    expect(parseAmount('0,500', 6)).toBe(500_000n);
    expect(parseAmount('1000,500', 6)).toBe(1_000_500_000n);
  });
  it('takes a leading or trailing decimal mark', () => {
    expect(parseAmount('.5', 6)).toBe(500_000n);
    expect(parseAmount(',5', 6)).toBe(500_000n);
    expect(parseAmount('5.', 6)).toBe(5_000_000n);
    expect(parseAmount('5,', 6)).toBe(5_000_000n);
  });
  it('still refuses mixed or repeated marks, letters and zero', () => {
    for (const bad of ['1,000.5', '1.000,5', '1,2,3', ',', '.', '1 000', 'ten', '0,0', '-0,5', '1e3']) expect(() => parseAmount(bad, 6), bad).toThrow();
    expect(() => parseAmount('0,0000001', 6)).toThrow(/At most 6 digits after the decimal mark/);
    expect(() => parseAmount('abc', 6)).toThrow(/12\.5 or 12,5/);
  });
});
