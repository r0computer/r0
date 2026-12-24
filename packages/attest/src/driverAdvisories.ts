// U-nvdrv: NVIDIA GPU driver bulletins and the attested driver version. No library imports, so the UI can use it.
import type { GpuFirmware } from './near.ts';

/** U-nvdrv: NVIDIA security bulletins for the Linux GPU driver whose fix the attested driver version shows
 *  (x-nvidia-gpu-driver-version, in NVIDIA's signed result). Fixed version per driver branch (data-center rows); a branch
 *  older than every listed one is treated as not fixed ("earlier branches might also be affected"); a branch between
 *  listed ones, with no row of its own, is treated as not fixed too (no fix was released for it). */
export interface DriverAdvisory { id: string; cve: string; url: string; published: string; reviewed: string; what: string; fixed: Record<number, string>;
  /** U-nvdrv-date: from this UTC day (YYYY-MM-DD) an older driver is a warning; before it, information only. */
  warnFrom?: string }
export const DRIVER_ADVISORIES: readonly DriverAdvisory[] = [{
  id: 'bulletin 5950', cve: 'CVE-2026-65152', published: '2026-12-07', reviewed: '2026-12-23',
  url: 'https://github.com/NVIDIA/product-security/blob/main/2026/5950/5950.md',
  what: 'a local user of the GPU can change memory shared with the host: privilege escalation inside the enclave',
  fixed: { 580: '580.196.11', 595: '595.112.13', 620: '620.70.10' },
  warnFrom: '2027-01-15', // owner decision U-nvdrv (b), 2026-12-24: time for the providers to update
}];
/** Whether the bulletin is a warning at this time (unix seconds). */
export function driverWarns(a: DriverAdvisory, nowSec: number = Date.now() / 1000): boolean {
  return !!a.warnFrom && nowSec * 1000 >= Date.parse(`${a.warnFrom}T00:00:00Z`);
}
/** Whether the bulletin's fix is in this driver: true (fixed), false (not fixed), undefined (no readable version). */
export function driverFixed(a: DriverAdvisory, version: string | undefined): boolean | undefined {
  const m = version ? /^(\d{3})\.(\d{1,3})(?:\.(\d{1,3}))?$/.exec(version.trim()) : null;
  if (!m) return undefined;
  const v = [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
  const branches = Object.keys(a.fixed).map(Number).sort((x, y) => x - y);
  if (v[0] > branches[branches.length - 1]) return true;
  const fix = a.fixed[v[0]];
  if (!fix) return false;
  const f = fix.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (v[i] !== (f[i] ?? 0)) return v[i] > (f[i] ?? 0);
  return true;
}
/** "; driver older than the fix for CVE-... (NVIDIA bulletin 5950: ...)" for each bulletin some GPU's driver lacks.
 *  Information until the bulletin's warnFrom day, said in the text; from then the same words, and the GPU check is a
 *  warning (driverWarnings). The attack needs code already running inside the enclave (a second step after, for example,
 *  a bug in the inference engine); the owner chose a warning from a date (OWNER_TODO, U-nvdrv, option b). */
export function driverAdvisoryNote(fw: GpuFirmware[], table: readonly DriverAdvisory[] = DRIVER_ADVISORIES, nowSec: number = Date.now() / 1000): string {
  const out: string[] = [];
  for (const a of table) {
    const old = [...new Set(fw.filter((f) => driverFixed(a, f.driver) === false).map((f) => f.driver))];
    if (old.length) out.push(`; driver ${old.join(', ')} is older than NVIDIA's fix for ${a.cve} (NVIDIA ${a.id}, ${a.what}; fixed in ${Object.values(a.fixed).join(', ')})${a.warnFrom ? (driverWarns(a, nowSec) ? `, a warning since ${a.warnFrom}` : `, information until ${a.warnFrom}, a warning from then`) : ''}`);
  }
  return out.join('');
}
/** The bulletins (CVE ids) that make this GPU check a warning now: driver not fixed and the warnFrom day reached. */
export function driverWarnings(fw: GpuFirmware[], table: readonly DriverAdvisory[] = DRIVER_ADVISORIES, nowSec: number = Date.now() / 1000): string[] {
  return table.filter((a) => driverWarns(a, nowSec) && fw.some((f) => driverFixed(a, f.driver) === false)).map((a) => a.cve);
}
