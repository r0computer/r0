import { describe, it, expect } from 'vitest';
import { CHUTES_MEASUREMENTS, CHUTES_MEASUREMENTS_READ } from '../src/chutesMeasurements.ts';

// U-chutesgemma (2026-12-23): only VM image versions with a public release are pinned. 1.6.1 (released 2026-12-21,
// upgrade window ends 2026-12-31) is in; 1.6.2 was listed by the provider without a release and stays out.
describe('Chutes VM image pins', () => {
  it('pins 1.6.1 and nothing unreleased', () => {
    const versions = new Set(CHUTES_MEASUREMENTS.map((m) => m.version));
    expect([...versions].sort()).toEqual(['1.4.0', '1.4.1', '1.5.0', '1.6.0', '1.6.1']);
    expect(CHUTES_MEASUREMENTS.some((m) => m.version === '1.6.1' && m.rtmr3.startsWith('5d0daee83876c6e9'))).toBe(true);
    expect(CHUTES_MEASUREMENTS_READ).toBe('2026-12-23');
  });
  it('every pin has the full set of lower-case 48-byte registers', () => {
    for (const m of CHUTES_MEASUREMENTS) for (const k of ['mrtd', 'rtmr0', 'rtmr1', 'rtmr2', 'rtmr3'] as const) expect(m[k]).toMatch(/^[0-9a-f]{96}$/);
  });
});
