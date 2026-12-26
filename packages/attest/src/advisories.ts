// Item 92: the hardware advisory table r0 applies, in one place for the Integrity page, `r0 advisories` and the docs.
// AMD rows come from r0's own floor (snp.ts, AMD_FLOORS); Intel's verdict comes from Intel's signed TCB info at check
// time, so r0 keeps no Intel table; advisories whose fix no attestation report shows are listed as not checkable.
// No library imports, so the UI can use it.
import { AMD_FLOORS, AMD_UCODE_FLOORS, type AmdFamily } from './snp.ts';
import { DRIVER_ADVISORIES, driverWarns } from './driverAdvisories.ts';

export interface AdvisoryRow {
  vendor: 'AMD' | 'Intel' | 'NVIDIA';
  id: string;
  cve?: string;
  name?: string;
  url: string;
  published?: string;
  /** Date r0 last read the vendor's page (r0's own rows only). */
  reviewed?: string;
  how: 'floor' | 'vendor-verdict' | 'not-checkable' | 'shown' | 'warn';
  /** What r0 requires, in words. */
  rule: string;
  /** Per product line: the value a report must reach (floor rows only). */
  floor?: { line: AmdFamily; snp: number; mitBit: number }[];
  /** R59: per CPU stepping, the TCB[MICROCODE] a report must reach (microcode floor rows only). */
  ucode?: { line: string; min: number }[];
}

const NOT_CHECKABLE: AdvisoryRow[] = [{
  vendor: 'AMD', id: 'AMD-SB-3061', cve: 'CVE-2026-40671', name: 'Skyfall', published: '2026-11-10', reviewed: '2026-12-20',
  url: 'https://www.amd.com/en/resources/product-security/bulletin/amd-sb-3061.html', how: 'not-checkable',
  rule: 'Not checkable: the fix is microcode, and AMD gives no TCB value for it, so no attestation report shows whether it is in.',
}];

export function advisoryTable(nowSec: number = Date.now() / 1000): AdvisoryRow[] {
  const amd: AdvisoryRow[] = AMD_FLOORS.map((f) => ({
    vendor: 'AMD', id: f.id, cve: f.cve, name: f.name, url: f.url, published: f.published, reviewed: f.reviewed, how: 'floor',
    rule: `SNP firmware security version in the signed report at least AMD's fixed value now, at launch and in the committed version, or AMD's mitigation bit set since launch; otherwise a warning (${f.impact}).`,
    floor: (Object.entries(f.fixed) as [AmdFamily, { snp: number; mitBit: number }][]).map(([line, v]) => ({ line, ...v })),
  }));
  const ucode: AdvisoryRow[] = AMD_UCODE_FLOORS.map((f) => ({
    vendor: 'AMD', id: f.id, cve: f.cve, name: f.name, url: f.url, published: f.published, reviewed: f.reviewed, how: 'floor',
    rule: `Microcode security version (TCB[MICROCODE]) in the signed report at least AMD's value for that CPU stepping, now, at launch and in the committed version; otherwise a warning (${f.impact}). A CPU stepping AMD gives no value for is named, not checked.`,
    ucode: f.fixed.map((x) => ({ line: x.line, min: x.min })),
  }));
  const intel: AdvisoryRow = {
    vendor: 'Intel', id: 'INTEL-SA-*', url: 'https://www.intel.com/content/www/us/en/security-center/default.html', how: 'vendor-verdict',
    rule: "Intel's own verdict at check time: TCB status and the advisories that apply, from Intel's signed TCB info (collateral). Anything but UpToDate is a warning naming those advisories. r0 keeps no Intel table of its own.",
  };
  const nvidia: AdvisoryRow[] = DRIVER_ADVISORIES.map((a) => ({
    vendor: 'NVIDIA', id: a.id, cve: a.cve, url: a.url, published: a.published, reviewed: a.reviewed, how: driverWarns(a, nowSec) ? 'warn' : 'shown',
    rule: `GPU driver version in NVIDIA's signed result against the fixed versions (${Object.values(a.fixed).join(', ')}); an older driver is named in the GPU check's details${!a.warnFrom ? ', not a warning' : driverWarns(a, nowSec) ? ` and is a warning (since ${a.warnFrom})` : `, as information until ${a.warnFrom} and a warning from that day`}. The attack (${a.what}) needs code already running inside the enclave${a.warnFrom && !driverWarns(a, nowSec) ? '; the date gives providers time to update' : ''}.`,
  }));
  return [...amd, ...ucode, ...NOT_CHECKABLE, intel, ...nvidia];
}

const LINE_NAME: Record<AmdFamily, string> = { Milan: 'Milan (EPYC 7003)', Genoa: 'Genoa, Bergamo, Siena (EPYC 8004, 9004)', Turin: 'Turin (EPYC 8005, 9005)' };
export const lineName = (l: AmdFamily) => LINE_NAME[l];
export const hex = (n: number) => `0x${n.toString(16).toUpperCase().padStart(2, '0')}`;

/** Plain-text lines for the terminal. */
export function advisoryLines(rows = advisoryTable()): string[] {
  const out: string[] = [];
  for (const r of rows) {
    out.push(`${r.vendor} ${r.id}${r.name || r.cve ? ` (${[r.name, r.cve].filter(Boolean).join(', ')})` : ''}: ${r.how === 'floor' ? 'checked, r0 floor' : r.how === 'vendor-verdict' ? "checked, vendor's verdict" : r.how === 'shown' ? 'checked, shown in the details' : r.how === 'warn' ? 'checked, a warning when not fixed' : 'not checkable'}`);
    out.push(`  ${r.rule}`);
    for (const f of r.floor ?? []) out.push(`  ${lineName(f.line)}: TCB[SNP] >= ${hex(f.snp)} or mitigation bit ${f.mitBit}`);
    for (const f of r.ucode ?? []) out.push(`  ${f.line}: TCB[MICROCODE] >= ${hex(f.min)}`);
    out.push(`  source ${r.url}${r.published ? `, published ${r.published}` : ''}${r.reviewed ? `, read by r0 ${r.reviewed}` : ''}`);
  }
  return out;
}
