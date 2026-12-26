import { describe, it, expect } from 'vitest';
import { advisoryTable, advisoryLines } from '../src/advisories.ts';
import { AMD_FLOORS } from '../src/snp.ts';
import { main } from '../../cli/src/r0.ts';

describe('hardware advisory table (item 92)', () => {
  it('lists the AMD floor r0 applies (same values as the check), Skyfall as not checkable, Intel as vendor verdict', () => {
    const t = advisoryTable(Date.parse('2027-01-01T00:00:00Z') / 1000); // SA-timebomb: fixed time, before warnFrom
    expect(t.map((r) => `${r.id}:${r.how}`)).toEqual(['AMD-SB-3059:floor', 'AMD-SB-3027:floor', 'AMD-SB-3061:not-checkable', 'INTEL-SA-*:vendor-verdict', 'bulletin 5950:shown']);
    expect(t[0].floor).toEqual(Object.entries(AMD_FLOORS[0].fixed).map(([line, v]) => ({ line, ...v })));
    expect(t.every((r) => /^https:\/\/(www\.|github\.com\/NVIDIA\/product-security\/)/.test(r.url))).toBe(true); // NVIDIA also publishes its bulletins there
  });
  it('the NVIDIA driver bulletin turns into a warning on its warnFrom day, not before (SA-timebomb)', () => {
    const how = (iso: string) => advisoryTable(Date.parse(iso) / 1000).find((r) => r.vendor === 'NVIDIA')!.how;
    expect(how('2027-01-14T23:59:59Z')).toBe('shown');
    expect(how('2027-01-15T00:00:00Z')).toBe('warn');
  });
  it('prints plain lines', () => {
    const l = advisoryLines();
    expect(l).toContain('AMD AMD-SB-3059 (Mior, CVE-2026-0462): checked, r0 floor');
    expect(l).toContain('  Genoa, Bergamo, Siena (EPYC 8004, 9004): TCB[SNP] >= 0x1E or mitigation bit 6');
    expect(l).toContain('  Turin (EPYC 8005, 9005): TCB[SNP] >= 0x08 or mitigation bit 12');
    expect(l.some((x) => /AMD-SB-3061 \(Skyfall, CVE-2026-40671\): not checkable/.test(x))).toBe(true);
    expect(l).toContain('AMD AMD-SB-3027 (StackWarp, CVE-2025-29943): checked, r0 floor'); // R59
    expect(l).toContain('  Genoa B1: TCB[MICROCODE] >= 0x56'); expect(l).toContain('  Turin Dense B0: TCB[MICROCODE] >= 0x4E');
  });
  it('`r0 advisories` prints it without any network request, and as JSON', async () => {
    const lines: string[] = [];
    const fetchImpl = (() => { throw new Error('no network expected'); }) as any;
    expect(await main(['advisories'], (s: string) => lines.push(s), fetchImpl)).toBe(0);
    expect(lines.join('\n')).toMatch(/Milan \(EPYC 7003\): TCB\[SNP\] >= 0x1F or mitigation bit 8/);
    const j: string[] = [];
    expect(await main(['advisories', '--json'], (s: string) => j.push(s), fetchImpl)).toBe(0);
    expect(JSON.parse(j.join('\n'))[0].id).toBe('AMD-SB-3059');
  });
});

import { strictReason } from '../src/strict.ts';
describe('strict rule shared by app and CLI (item 93)', () => {
  it('only a fully verified result passes; the AMD floor warning is refused', () => {
    expect(strictReason({ state: 'verified', checks: [{ id: 'quote', status: 'pass' }, { id: 'operator', status: 'skip' }] })).toBeUndefined();
    expect(strictReason({ state: 'degraded', checks: [{ id: 'amd', status: 'warn', label: 'AMD platform fixes for known SEV-SNP attacks' }] })).toBe('AMD platform fixes for known SEV-SNP attacks: warning');
    expect(strictReason({ state: 'verified', checks: [{ id: 'keylog', status: 'warn' }] })).toBe('keylog: warning');
  });
});

