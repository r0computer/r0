import { describe, it, expect } from 'vitest';
import { DRIVER_ADVISORIES, driverFixed, driverAdvisoryNote, driverWarnings, driverWarns } from '../src/driverAdvisories.ts';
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

  const before = Date.parse('2027-01-14T23:59:59Z') / 1000, from = Date.parse('2027-01-15T00:00:00Z') / 1000;
  const old = [{ gpu: 'a', driver: '595.71.05' }, { gpu: 'b', driver: '595.71.05' }, { gpu: 'c', driver: '595.112.13' }];

  it('names the old drivers once in the GPU check details, and nothing when all are fixed or unknown', () => {
    const base = "; driver 595.71.05 is older than NVIDIA's fix for CVE-2026-65152 (NVIDIA bulletin 5950, " + b5950.what + '; fixed in 580.196.11, 595.112.13, 620.70.10)';
    expect(driverAdvisoryNote(old, undefined, before)).toBe(base + ', information until 2027-01-15, a warning from then');
    expect(driverAdvisoryNote(old, undefined, from)).toBe(base + ', a warning since 2027-01-15');
    expect(driverAdvisoryNote([{ gpu: 'a', driver: '595.112.13' }, { gpu: 'b' }], undefined, from)).toBe('');
  });

  it('U-nvdrv-date: information before 2027-01-15 (UTC), a warning from that day; fixed or unknown drivers never warn', () => {
    expect(b5950.warnFrom).toBe('2027-01-15'); // owner decision U-nvdrv, option b
    expect(driverWarns(b5950, before)).toBe(false);
    expect(driverWarns(b5950, from)).toBe(true);
    expect(driverWarnings(old, undefined, before)).toEqual([]);
    expect(driverWarnings(old, undefined, from)).toEqual(['CVE-2026-65152']);
    expect(driverWarnings([{ gpu: 'c', driver: '595.112.13' }, { gpu: 'd' }], undefined, from)).toEqual([]);
    expect(driverWarnings(old, [{ ...b5950, warnFrom: undefined }], from + 365 * 86400)).toEqual([]); // no date: never a warning
  });

  it('is in the advisory table as shown until the date, then as a warning', () => {
    const row = advisoryTable(before).find((r) => r.vendor === 'NVIDIA')!;
    expect(row).toMatchObject({ id: 'bulletin 5950', cve: 'CVE-2026-65152', how: 'shown' });
    expect(row.rule).toMatch(/as information until 2027-01-15 and a warning from that day/);
    expect(advisoryLines(advisoryTable(before))).toContain('NVIDIA bulletin 5950 (CVE-2026-65152): checked, shown in the details');
    const later = advisoryTable(from).find((r) => r.vendor === 'NVIDIA')!;
    expect(later.how).toBe('warn');
    expect(later.rule).toMatch(/is a warning \(since 2027-01-15\)/);
    expect(advisoryLines(advisoryTable(from))).toContain('NVIDIA bulletin 5950 (CVE-2026-65152): checked, a warning when not fixed');
  });
});
