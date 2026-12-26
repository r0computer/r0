import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { parseSnpPlatform, describeSnp, amdVerdict, AMD_FLOORS, type SnpPlatform } from '../src/snp.ts';
import { SOFTWARE_FIELDS } from '../src/facts.ts';
import { replayEvidence } from '../src/evidence.ts';
import { identityFacts } from '../src/facts.ts';

const fx = (n: string) => fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');

describe('AMD SEV-SNP platform versions', () => {
  it('reads CPU, firmware and reported TCB from a recorded router report', () => {
    const p = parseSnpPlatform(new Uint8Array(Buffer.from(fx('snp-report-tinfoil-router.b64').trim(), 'base64')))!;
    expect(p).toEqual({ cpu: 'Genoa', firmware: '1.55 build 49', tcb: { bootloader: 10, tee: 0, snp: 27, microcode: 88 }, reportedTcb: '0a00000000001b58', family: 'Genoa', mitVector: 0b1111, launchMitVector: 0b1111, launchSnp: 27, committedSnp: 27, ciphertextHiding: false, cpuid: { fam: 0x19, mod: 0x11, step: 1 }, launchMicrocode: 88, committedMicrocode: 88 });
    expect(describeSnp(p)).toBe('AMD Genoa, SEV firmware 1.55 build 49; TCB boot loader 10, TEE 0, SNP 27, microcode 88');
    expect(parseSnpPlatform(new Uint8Array(100))).toBeUndefined();
  });
  it('a recorded Tinfoil check names them in the CPU vendor check and as a tracked fact', async () => {
    const e = JSON.parse(fx('tinfoil-router-evidence.json'));
    const v = await replayEvidence(e);
    expect(v.state).not.toBe('failed');
    expect(v.checks.find((c) => c.id === 'quote')!.detail).toMatch(/AMD Genoa, SEV firmware 1\.55 build 49; TCB boot loader 10/);
    expect(identityFacts(v).snp).toBe('Genoa, firmware 1.55 build 49, TCB 0a00000000001b58');
  }, 60_000);
  it('the recorded router (Dec 19) is below the Mior fix: a warning naming AMD-SB-3059, and the fact is tracked', async () => {
    const v = await replayEvidence(JSON.parse(fx('tinfoil-router-evidence.json')));
    const c = v.checks.find((x) => x.id === 'amd')!;
    expect(c.status).toBe('warn');
    expect(c.detail).toMatch(/AMD-SB-3059 \(Mior, CVE-2026-0462\) not fixed: SNP firmware security version 27, fixed from 30 \(or mitigation bit 6 since launch\)/);
    expect(c.detail).toMatch(/ciphertext hiding off$/);
    expect(v.state).toBe('degraded');
    expect(identityFacts(v).amd).toBe('not fixed: AMD-SB-3059');
    expect(SOFTWARE_FIELDS).not.toContain('amd');
  }, 60_000);
});

const plat = (o: Partial<SnpPlatform> & { snp: number }): SnpPlatform => ({ cpuid: { fam: 0x19, mod: 0x11, step: 1 }, cpu: o.cpu ?? 'Genoa', firmware: '1.55 build 49', tcb: { bootloader: 10, tee: 0, snp: o.snp, microcode: 88 }, reportedTcb: '', family: 'family' in o ? o.family : 'Genoa', mitVector: o.mitVector, launchMitVector: 'launchMitVector' in o ? o.launchMitVector : o.mitVector, launchSnp: o.launchSnp, committedSnp: o.committedSnp, ciphertextHiding: o.ciphertextHiding });

describe('r0 AMD advisory floor', () => {
  it('uses AMD-SB-3059 values per product line', () => {
    expect(AMD_FLOORS[0].fixed).toEqual({ Milan: { snp: 0x1f, mitBit: 8 }, Genoa: { snp: 0x1e, mitBit: 6 }, Turin: { snp: 0x08, mitBit: 12 } });
    expect(amdVerdict(plat({ snp: 0x1e })).status).toBe('pass');
    expect(amdVerdict(plat({ snp: 0x1d })).status).toBe('warn');
    expect(amdVerdict(plat({ snp: 0x1e, family: 'Milan', cpu: 'Milan' })).status).toBe('warn');
    expect(amdVerdict(plat({ snp: 0x1f, family: 'Milan', cpu: 'Milan' })).status).toBe('pass');
    expect(amdVerdict(plat({ snp: 0x08, family: 'Turin', cpu: 'Turin' })).status).toBe('pass');
    expect(amdVerdict(plat({ snp: 0x07, family: 'Turin', cpu: 'Turin' })).open).toEqual(['AMD-SB-3059']);
  });
  it('the mitigation bit counts as fixed; another bit does not', () => {
    const ok = amdVerdict(plat({ snp: 27, mitVector: 1 << 6, ciphertextHiding: true }));
    expect(ok.status).toBe('pass');
    expect(ok.detail).toBe('AMD-SB-3059 (Mior) fixed (mitigation bit 6 set since launch); AMD-SB-3027 (StackWarp) fixed (microcode security version 88, fixed from 86 on Genoa B1); ciphertext hiding on');
    expect(amdVerdict(plat({ snp: 27, mitVector: 1 << 8 })).status).toBe('warn');
    expect(amdVerdict(plat({ snp: 27, family: 'Turin', cpu: 'Turin', mitVector: 1 << 12 })).status).toBe('pass');
  });
  it('the fix must have held at launch and be committed (review 92a)', () => {
    const late = amdVerdict(plat({ snp: 0x1e, launchSnp: 0x1b, committedSnp: 0x1e }));
    expect(late.status).toBe('warn');
    expect(late.detail).toMatch(/security version 27 \(at launch or committed; 30 now\), fixed from 30/);
    expect(amdVerdict(plat({ snp: 0x1e, launchSnp: 0x1e, committedSnp: 0x1b })).status).toBe('warn');
    expect(amdVerdict(plat({ snp: 0x1e, launchSnp: 0x1e, committedSnp: 0x1e })).status).toBe('pass');
    expect(amdVerdict(plat({ snp: 27, mitVector: 1 << 6, launchMitVector: 0 })).status).toBe('warn');
  });
  it('a CPU without a table is a warning that says so', () => {
    const v = amdVerdict(plat({ snp: 99, family: undefined, cpu: 'family 1ah' }));
    expect(v.status).toBe('warn');
    expect(v.detail).toMatch(/no AMD advisory table for family 1ah/);
    expect(v.open).toBeUndefined();
  });
  it('maps CPU models to product lines', () => {
    const r = new Uint8Array(0x4a0);
    new DataView(r.buffer).setUint32(0, 5, true);
    const at = (fam: number, mod: number) => { r[0x188] = fam; r[0x189] = mod; return parseSnpPlatform(r)!; };
    expect(at(0x19, 0x01).family).toBe('Milan');
    expect(at(0x19, 0x11).family).toBe('Genoa');
    expect(at(0x19, 0xa0)).toMatchObject({ cpu: 'Bergamo/Siena', family: 'Genoa' });
    expect(at(0x1a, 0x02).family).toBe('Turin');
    expect(at(0x1a, 0x11).family).toBe('Turin');
    expect(at(0x1a, 0x50).family).toBeUndefined();
    expect(at(0x19, 0x30).family).toBeUndefined();
    new DataView(r.buffer).setUint32(0x40, 0x10, true);
    expect(at(0x19, 0x11).ciphertextHiding).toBe(true);
  });
});

describe('R59: AMD-SB-3027 StackWarp, a microcode floor per CPU stepping', () => {
  const gen = (o: Partial<SnpPlatform>): SnpPlatform => ({ ...plat({ snp: 0x1e }), ...o });
  it('the recorded Tinfoil router (Genoa B1, microcode 88) is fixed; 85 is not, and the warning names it', () => {
    const v = amdVerdict(gen({ tcb: { bootloader: 10, tee: 0, snp: 0x1e, microcode: 85 } }));
    expect(v.status).toBe('warn'); expect(v.open).toEqual(['AMD-SB-3027']);
    expect(v.detail).toMatch(/AMD-SB-3027 \(StackWarp, CVE-2025-29943\) not fixed: microcode security version 85, fixed from 86 on Genoa B1; a malicious host can corrupt the stack pointer/);
    expect(amdVerdict(gen({})).status).toBe('pass');
  });
  it('the stepping decides the value: Genoa-X fixed from 0x51, Bergamo/Siena from 0x1B, Turin C1 0x51, Turin Dense 0x4E', () => {
    const at = (fam: number, mod: number, step: number, mc: number, family: any = 'Genoa', snp = 0x1e) => amdVerdict({ ...plat({ snp, family, cpu: 'x' }), cpuid: { fam, mod, step }, tcb: { bootloader: 0, tee: 0, snp, microcode: mc } }).open;
    expect(at(0x19, 0x11, 2, 0x51)).toEqual([]); expect(at(0x19, 0x11, 2, 0x50)).toEqual(['AMD-SB-3027']);
    expect(at(0x19, 0xa0, 2, 0x1b)).toEqual([]); expect(at(0x19, 0xa0, 2, 0x1a)).toEqual(['AMD-SB-3027']);
    expect(at(0x1a, 0x02, 1, 118, 'Turin', 8)).toEqual([]); expect(at(0x1a, 0x02, 1, 0x50, 'Turin', 8)).toEqual(['AMD-SB-3027']);
    expect(at(0x1a, 0x11, 0, 0x4e, 'Turin', 8)).toEqual([]);
    expect(at(0x19, 0x01, 1, 0xdd, 'Milan', 0x1f)).toEqual(['AMD-SB-3027']); expect(at(0x19, 0x01, 2, 0x47, 'Milan', 0x1f)).toEqual([]);
  });
  it('a lower microcode at launch or committed (roll-back) counts; an unknown stepping or no stepping is named, not a warning', () => {
    const late = amdVerdict(gen({ launchMicrocode: 80 }));
    expect(late.open).toEqual(['AMD-SB-3027']); expect(late.detail).toMatch(/microcode security version 80 \(at launch or committed; 88 now\)/);
    expect(amdVerdict(gen({ committedMicrocode: 70 })).open).toEqual(['AMD-SB-3027']);
    const odd = amdVerdict(gen({ cpuid: { fam: 0x19, mod: 0x11, step: 7 } }));
    expect(odd.status).toBe('pass'); expect(odd.detail).toMatch(/AMD-SB-3027 \(StackWarp\) not checked: AMD's bulletin gives no microcode value for this CPU \(family 19h model 11h stepping 7\)/);
    expect(amdVerdict(gen({ cpuid: undefined })).detail).toMatch(/not checked: .*the report does not name the stepping/);
  });
});
