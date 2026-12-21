// AMD SEV-SNP platform versions from an attestation report (AMD SEV-SNP ABI, report v2+): the CPU family/model,
// the SEV firmware version running now, and the reported TCB (boot loader, TEE, SNP firmware and microcode security
// versions; Turin adds FMC and moves the fields). The report's signature is checked elsewhere (Tinfoil verifier);
// this only reads the fields of a report that already verified.
export type AmdFamily = 'Milan' | 'Genoa' | 'Turin';
export interface SnpPlatform {
  cpu: string; firmware: string; tcb: { fmc?: number; bootloader: number; tee: number; snp: number; microcode: number }; reportedTcb: string;
  /** Product line for AMD's advisory tables (Genoa covers Bergamo and Siena); absent for a CPU r0 has no table for. */
  family?: AmdFamily;
  /** CURRENT_MIT_VECTOR (report version 5+, offset 0x200): mitigations the firmware applies now. Low 32 bits. */
  mitVector?: number;
  /** LAUNCH_MIT_VECTOR (report version 5+, offset 0x1F8): mitigations in force when the VM was launched. Low 32 bits. */
  launchMitVector?: number;
  /** TCB[SNP] of LAUNCH_TCB (0x1F0) and COMMITTED_TCB (0x1E0): firmware the VM started on, and the version the host can
   *  roll back to. A fix counts only when it held at launch and cannot be rolled back (review 92a). */
  launchSnp?: number; committedSnp?: number;
  /** PLATFORM_INFO bit 4: ciphertext hiding for DRAM is on (the host cannot read guest ciphertext). */
  ciphertextHiding?: boolean;
}

export function parseSnpPlatform(r: Uint8Array): SnpPlatform | undefined {
  if (r.length < 0x2a0) return undefined;
  const dv = new DataView(r.buffer, r.byteOffset, r.byteLength);
  const version = dv.getUint32(0, true);
  if (version < 2) return undefined;
  const t = r.subarray(0x180, 0x188);
  const fam = version >= 3 ? r[0x188] : 0, mod = version >= 3 ? r[0x189] : 0;
  const turin = fam === 0x1a;
  const cpu = fam === 0x19 ? (mod < 0x10 ? 'Milan' : mod < 0x20 ? 'Genoa' : mod >= 0xa0 && mod < 0xb0 ? 'Bergamo/Siena' : `family 19h model ${mod.toString(16)}h`) : turin ? 'Turin' : fam ? `family ${fam.toString(16)}h` : 'unknown CPU';
  // Family 19h: Milan models 00h-0Fh, Genoa 10h-1Fh, Bergamo/Siena A0h-AFh (Genoa firmware). Family 1Ah: Turin 00h-1Fh.
  const family: AmdFamily | undefined = fam === 0x19 ? (mod < 0x10 ? 'Milan' : mod < 0x20 || (mod >= 0xa0 && mod < 0xb0) ? 'Genoa' : undefined) : turin && mod < 0x20 ? 'Turin' : undefined;
  const mitVector = version >= 5 ? dv.getUint32(0x200, true) : undefined;
  const launchMitVector = version >= 5 ? dv.getUint32(0x1f8, true) : undefined;
  const snpOf = (off: number) => r[off + (turin ? 3 : 6)];
  const launchSnp = snpOf(0x1f0), committedSnp = snpOf(0x1e0);
  const ciphertextHiding = (dv.getUint32(0x40, true) & 0x10) !== 0;
  const tcb = turin ? { fmc: t[0], bootloader: t[1], tee: t[2], snp: t[3], microcode: t[7] } : { bootloader: t[0], tee: t[1], snp: t[6], microcode: t[7] };
  return {
    cpu, firmware: `${r[0x1ea]}.${r[0x1e9]} build ${r[0x1e8]}`, tcb, reportedTcb: [...t].map((b) => b.toString(16).padStart(2, '0')).join(''),
    ...(family ? { family } : {}), ...(mitVector !== undefined ? { mitVector } : {}), ...(launchMitVector !== undefined ? { launchMitVector } : {}),
    launchSnp, committedSnp, ciphertextHiding,
  };
}

export const describeSnp = (p: SnpPlatform) =>
  `AMD ${p.cpu}, SEV firmware ${p.firmware}; TCB ${p.tcb.fmc !== undefined ? `FMC ${p.tcb.fmc}, ` : ''}boot loader ${p.tcb.bootloader}, TEE ${p.tcb.tee}, SNP ${p.tcb.snp}, microcode ${p.tcb.microcode}`;

/** AMD advisories with a fix an attestation report can show: the TCB[SNP] value from AMD's table "TCB Values for SNP
 *  Attestation" and the mitigation bit, per product line. Read from AMD's pages; `reviewed` is the date r0 last read
 *  them. AMD-SB-3061 (Skyfall) is left out on purpose: its fix is microcode with no TCB value, so no report shows it. */
export interface AmdFloor { id: string; cve: string; name: string; url: string; published: string; reviewed: string; impact: string; fixed: Record<AmdFamily, { snp: number; mitBit: number }> }
export const AMD_FLOORS: AmdFloor[] = [{
  id: 'AMD-SB-3059', cve: 'CVE-2026-0462', name: 'Mior', published: '2026-11-10', reviewed: '2026-12-20',
  url: 'https://www.amd.com/en/resources/product-security/bulletin/amd-sb-3059.html',
  impact: 'a malicious host can redirect device memory (MMIO) and break the integrity of the enclave memory',
  fixed: { Milan: { snp: 0x1f, mitBit: 8 }, Genoa: { snp: 0x1e, mitBit: 6 }, Turin: { snp: 0x08, mitBit: 12 } },
}];

export interface AmdVerdict { status: 'pass' | 'warn'; detail: string; /** Undefined when r0 has no table for the CPU. */ open?: string[] }

/** r0's own floor for an AMD SEV-SNP platform (only call on a report whose signature verified). A fix counts when the
 *  lowest of the reported, launch and committed TCB reaches AMD's value (so the VM did not start exposed and the host
 *  cannot roll back to vulnerable firmware), or both the launch and the current mitigation vector carry AMD's bit.
 *  Below the floor is a warning naming the advisory, as Intel's out-of-date verdicts are. */
export function amdVerdict(p: SnpPlatform, floors: AmdFloor[] = AMD_FLOORS): AmdVerdict {
  const ch = `ciphertext hiding ${p.ciphertextHiding ? 'on' : 'off'}`;
  if (!p.family) return { status: 'warn', detail: `r0 has no AMD advisory table for ${p.cpu}, so it cannot say which known attacks are fixed; ${ch}` };
  const fam = p.family;
  const parts: string[] = [];
  const open: string[] = [];
  for (const f of floors) {
    const want = f.fixed[fam];
    const low = Math.min(p.tcb.snp, p.launchSnp ?? p.tcb.snp, p.committedSnp ?? p.tcb.snp);
    const byTcb = low >= want.snp;
    const bit = (v?: number) => v !== undefined && want.mitBit < 32 && ((v >>> want.mitBit) & 1) === 1;
    const byBit = bit(p.mitVector) && bit(p.launchMitVector);
    const seen = low === p.tcb.snp ? `${p.tcb.snp}` : `${low} (at launch or committed; ${p.tcb.snp} now)`;
    if (byTcb || byBit) parts.push(`${f.id} (${f.name}) fixed (${byTcb ? `SNP firmware security version ${seen}, fixed from ${want.snp}` : `mitigation bit ${want.mitBit} set since launch`})`);
    else {
      open.push(f.id);
      parts.push(`${f.id} (${f.name}, ${f.cve}) not fixed: SNP firmware security version ${seen}, fixed from ${want.snp} (or mitigation bit ${want.mitBit} since launch); ${f.impact}`);
    }
  }
  return { status: open.length ? 'warn' : 'pass', detail: `${parts.join('; ')}; ${ch}`, open };
}
