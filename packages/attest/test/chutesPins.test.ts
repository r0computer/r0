import { describe, it, expect } from 'vitest';
import { CHUTES_MEASUREMENTS, CHUTES_MEASUREMENTS_READ } from '../src/chutesMeasurements.ts';

// U-chutesgemma (2026-12-23): only VM image versions with a public release are pinned. 1.6.1 (released 2026-12-21,
// upgrade window ends 2026-12-31) is in. U-chutes162 (2026-12-24): 1.6.2 released 2026-12-23, now pinned too
// (first seen live on a Kimi K3 instance as an unknown image at 2026-12-24 01:50 UTC).
describe('Chutes VM image pins', () => {
  it('pins 1.6.1 and 1.6.2 and nothing unreleased', () => {
    const versions = new Set(CHUTES_MEASUREMENTS.map((m) => m.version));
    expect([...versions].sort()).toEqual(['1.4.0', '1.4.1', '1.5.0', '1.6.0', '1.6.1', '1.6.2']);
    expect(CHUTES_MEASUREMENTS.some((m) => m.version === '1.6.1' && m.rtmr3.startsWith('5d0daee83876c6e9'))).toBe(true);
    expect(CHUTES_MEASUREMENTS.filter((m) => m.version === '1.6.2').length).toBe(24);
    expect(CHUTES_MEASUREMENTS.some((m) => m.version === '1.6.2' && m.rtmr3.startsWith('b4882bb2531ff7f6') && m.name.startsWith('8xb300'))).toBe(true);
    expect(CHUTES_MEASUREMENTS_READ).toBe('2026-12-24');
  });
  it('every pin has the full set of lower-case 48-byte registers', () => {
    for (const m of CHUTES_MEASUREMENTS) for (const k of ['mrtd', 'rtmr0', 'rtmr1', 'rtmr2', 'rtmr3'] as const) expect(m[k]).toMatch(/^[0-9a-f]{96}$/);
  });
});
