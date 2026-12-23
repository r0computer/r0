import { describe, it, expect } from 'vitest';
import { DRIVER_ADVISORIES, driverFixed, driverAdvisoryNote } from '../src/driverAdvisories.ts';
import { advisoryTable, advisoryLines } from '../src/advisories.ts';

const b5950 = DRIVER_ADVISORIES[0];

describe('U-nvdrv: GPU driver against NVIDIA bulletin 5950', () => {
  it('compares within a branch, treats older and unlisted branches as not fixed and newer ones as fixed', () => {
    expect(driverFixed(b5950, '595.58.03')).toBe(false); // what NEAR reported on 2026-12-23
    expect(driverFixed(b5950, '595.91.07')).toBe(false);
    expect(driverFixed(b5950, '595.112.13')).toBe(true);
    expect(driverFixed(b5950, '595.112.12')).toBe(false);
    expect(driverFixed(b5950, '595.120.01')).toBe(true);
    expect(driverFixed(b5950, '580.196.11')).toBe(true);
    expect(driverFixed(b5950, '580.105.08')).toBe(false);
    expect(driverFixed(b5950, '570.195.03')).toBe(false); // older branch: "might also be affected"
    expect(driverFixed(b5950, '590.48.01')).toBe(false);  // between listed branches, no fix of its own
    expect(driverFixed(b5950, '620.70.10')).toBe(true);
    expect(driverFixed(b5950, '625.10.01')).toBe(true);
    for (const v of [undefined, '', 'latest', '595', '595.x.1', '1595.1.1']) expect(driverFixed(b5950, v)).toBeUndefined();
  });

  it('names the old drivers once in the GPU check details, and nothing when all are fixed or unknown', () => {
    const note = driverAdvisoryNote([{ gpu: 'a', driver: '595.71.05' }, { gpu: 'b', driver: '595.71.05' }, { gpu: 'c', driver: '595.112.13' }]);
    expect(note).toBe("; driver 595.71.05 is older than NVIDIA's fix for CVE-2026-65152 (NVIDIA bulletin 5950, " + b5950.what + '; fixed in 580.196.11, 595.112.13, 620.70.10)');
    expect(driverAdvisoryNote([{ gpu: 'a', driver: '595.112.13' }, { gpu: 'b' }])).toBe('');
  });

  it('is in the advisory table as shown, not as a floor', () => {
    const row = advisoryTable().find((r) => r.vendor === 'NVIDIA')!;
    expect(row).toMatchObject({ id: 'bulletin 5950', cve: 'CVE-2026-65152', how: 'shown' });
    expect(row.rule).toMatch(/not a warning/);
    expect(advisoryLines()).toContain('NVIDIA bulletin 5950 (CVE-2026-65152): checked, shown in the details');
  });
});
