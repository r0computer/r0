// Item 79: privacy padding data per local day, kept on this device.
import { describe, it, expect } from 'vitest';
import { addPad, padTotal, formatBytes } from '../src/lib/padUsage.ts';

describe('padding data used', () => {
  const at = (s: string) => new Date(s + 'T12:00:00');
  it('adds per local day, sums the last 30 days, and forgets days older than 60', () => {
    let b = addPad({}, 1000, at('2026-12-20'));
    b = addPad(b, 500, at('2026-12-20'));
    b = addPad(b, 2000, at('2026-11-25'));
    b = addPad(b, 7000, at('2026-11-01'));
    expect(b['2026-12-20']).toBe(1500);
    expect(padTotal(b, 30, at('2026-12-20'))).toBe(3500);
    expect(padTotal(b, 60, at('2026-12-20'))).toBe(10500);
    const later = addPad(b, 1, at('2027-01-05'));
    expect(later['2026-11-01']).toBeUndefined();
    expect(later['2026-11-25']).toBe(2000);
  });
  it('ignores malformed entries from storage', () => {
    expect(padTotal({ 'x': 5, '2026-12-20': -3, '2026-12-19': NaN, '2026-12-18': 10 } as any, 30, at('2026-12-20'))).toBe(10);
    expect(padTotal(undefined)).toBe(0);
  });
  it('formats sizes', () => {
    expect(formatBytes(512)).toBe('512 bytes');
    expect(formatBytes(160_000)).toBe('160 KB');
    expect(formatBytes(4_200_000)).toBe('4.2 MB');
    expect(formatBytes(42_000_000)).toBe('42 MB');
    expect(formatBytes(1_500_000_000)).toBe('1.5 GB');
  });
});
