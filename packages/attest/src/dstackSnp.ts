// dstack attestation on AMD SEV-SNP, as NEAR AI Cloud sends it in `model_attestations[].dstack_attestation` (hex).
// Everything here is r0's own reading of the format; the report signature (VCEK chain to AMD's pinned root, CRL) is
// checked by the AMD verifier r0 already uses for its second provider.
//
// Layout (SCALE encoding): 0x00 (legacy versioned, V0) | 0x03 (AMD SEV-SNP quote) | compact len + SNP report (1184)
// | compact count + cert chain (each compact len + bytes) | compact len + mr_config (JSON) | compact count + runtime
// events (each: compact len + name, compact len + payload) | report_data (64, no prefix) | compact len + vm_config (JSON).
//
// What binds what:
//  - REPORT_DATA (signed) = enclave signing key (32) || the verifier's nonce (32).
//  - HOST_DATA (signed) = SHA-256("dstack-mr-config-v3:" || 0x00 || mr_config): app id, compose hash, GPU policy hash.
//  - MEASUREMENT (signed) = SEV-SNP launch digest of the firmware, kernel, initrd and kernel command line, recomputed
//    here from vm_config.sev_snp_measurement (a CBOR document whose hash is listed in the OS image's sha256sum file,
//    and the hash of that file is the OS image hash).
// SNP has no runtime-extendable register: runtime events in the blob are not authenticated and are not used.
import { sha256, sha384 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, enc, b64decode } from './bytes.ts';

export interface DstackSnp {
  report: Uint8Array;
  certChain: Uint8Array[];
  mrConfig: string;
  runtimeEvents: number;
  reportData: Uint8Array;
  vmConfig: string;
}

class Reader {
  p = 0;
  constructor(private b: Uint8Array) {}
  byte(): number { if (this.p >= this.b.length) throw new Error('dstack attestation ends early'); return this.b[this.p++]; }
  take(n: number): Uint8Array { if (n < 0 || this.p + n > this.b.length) throw new Error('dstack attestation ends early'); const out = this.b.subarray(this.p, this.p + n); this.p += n; return out; }
  compact(): number {
    const b0 = this.byte();
    const mode = b0 & 3;
    if (mode === 0) return b0 >> 2;
    if (mode === 1) return ((b0 | (this.byte() << 8)) >>> 2);
    if (mode === 2) { const x = b0 | (this.byte() << 8) | (this.byte() << 16) | (this.byte() << 24); return (x >>> 2); }
    const n = (b0 >> 2) + 4;
    const bytes = this.take(n);
    let v = 0;
    for (let i = n - 1; i >= 0; i--) v = v * 256 + bytes[i];
    if (!Number.isSafeInteger(v)) throw new Error('length too large');
    return v;
  }
  vec(): Uint8Array { return this.take(this.compact()); }
  get done() { return this.p === this.b.length; }
}

const MAX_CERTS = 8, MAX_EVENTS = 4096;

/** Parses the hex blob. Throws on anything that is not exactly an SNP attestation (no trailing bytes). */
export function parseDstackSnp(hex: string): DstackSnp {
  if (typeof hex !== 'string' || !/^([0-9a-fA-F]{2})+$/.test(hex)) throw new Error('dstack attestation is not hex');
  const r = new Reader(hexToBytes(hex));
  if (r.byte() !== 0) throw new Error('unknown dstack attestation version');
  const variant = r.byte();
  if (variant !== 3) throw new Error(`dstack attestation is not AMD SEV-SNP (quote type ${variant})`);
  const report = r.vec();
  if (report.length !== 1184) throw new Error(`SNP report has ${report.length} bytes, expected 1184`);
  const nCerts = r.compact();
  if (nCerts > MAX_CERTS) throw new Error('too many certificates');
  const certChain: Uint8Array[] = [];
  for (let i = 0; i < nCerts; i++) certChain.push(r.vec());
  const mrConfig = new TextDecoder('utf-8', { fatal: true }).decode(r.vec());
  const runtimeEvents = r.compact();
  if (runtimeEvents > MAX_EVENTS) throw new Error('too many runtime events');
  for (let i = 0; i < runtimeEvents; i++) { r.vec(); r.vec(); }
  const reportData = r.take(64);
  const vmConfig = new TextDecoder('utf-8', { fatal: true }).decode(r.vec());
  if (!r.done) throw new Error('trailing bytes after the dstack attestation');
  return { report, certChain, mrConfig, runtimeEvents, reportData, vmConfig };
}

/** SNP report fields r0 checks (AMD SEV-SNP ABI, report version 2+). */
export interface SnpFields { version: number; policy: bigint; vmpl: number; signingKey: number; maskChipKey: boolean; reportData: Uint8Array; measurement: Uint8Array; hostData: Uint8Array; chipId: Uint8Array }
export function snpFields(r: Uint8Array): SnpFields {
  const dv = new DataView(r.buffer, r.byteOffset, r.byteLength);
  const keyInfo = dv.getUint32(0x48, true);
  return {
    version: dv.getUint32(0, true), policy: dv.getBigUint64(8, true), vmpl: dv.getUint32(0x30, true),
    signingKey: (keyInfo >> 2) & 7, maskChipKey: (keyInfo & 2) !== 0,
    reportData: r.subarray(0x50, 0x90), measurement: r.subarray(0x90, 0xc0), hostData: r.subarray(0xc0, 0xe0), chipId: r.subarray(0x1a0, 0x1e0),
  };
}
/** Guest policy bits: 19 = debugging allowed, 18 = migration agent allowed. */
export const policyAllowsDebug = (p: bigint) => (p & (1n << 19n)) !== 0n;
export const policyAllowsMigration = (p: bigint) => (p & (1n << 18n)) !== 0n;

/** HOST_DATA for an mr_config document, over its exact bytes. */
export function mrConfigHostData(mrConfig: string): Uint8Array {
  const pre = enc.encode('dstack-mr-config-v3:');
  const doc = enc.encode(mrConfig);
  const buf = new Uint8Array(pre.length + 1 + doc.length);
  buf.set(pre, 0); buf[pre.length] = 0; buf.set(doc, pre.length + 1);
  return sha256(buf);
}

export interface MrConfig { appId: string; composeHash: string; gpuPolicyHash?: string; instanceId?: string; keyProvider?: string }
export function parseMrConfig(s: string): MrConfig {
  const j = JSON.parse(s);
  const hex = (v: unknown, n: number, name: string, optional = false) => {
    if (v === undefined && optional) return undefined;
    if (typeof v !== 'string' || !new RegExp(`^[0-9a-f]{${n * 2}}$`).test(v.toLowerCase())) throw new Error(`mr_config ${name} is not ${n} bytes`);
    return v.toLowerCase();
  };
  return {
    appId: hex(j.app_id, 20, 'app_id')!, composeHash: hex(j.compose_hash, 32, 'compose_hash')!,
    gpuPolicyHash: hex(j.gpu_policy_hash, 32, 'gpu_policy_hash', true), instanceId: hex(j.instance_id, 20, 'instance_id', true),
    keyProvider: typeof j.key_provider === 'string' ? j.key_provider : undefined,
  };
}

// --- minimal CBOR (definite lengths: unsigned ints, byte and text strings, arrays, maps) ---
function cbor(b: Uint8Array, p: number, depth = 0): [any, number] {
  if (depth > 16) throw new Error('CBOR nested too deep');
  if (p >= b.length) throw new Error('CBOR ends early');
  const ib = b[p++], mt = ib >> 5, ai = ib & 31;
  let v: number;
  if (ai < 24) v = ai;
  else if (ai === 24) v = b[p++];
  else if (ai === 25) { v = (b[p] << 8) | b[p + 1]; p += 2; }
  else if (ai === 26) { v = ((b[p] << 24) >>> 0) + (b[p + 1] << 16) + (b[p + 2] << 8) + b[p + 3]; p += 4; }
  else if (ai === 27) { v = 0; for (let i = 0; i < 8; i++) v = v * 256 + b[p + i]; p += 8; if (!Number.isSafeInteger(v)) throw new Error('CBOR integer too large'); }
  else throw new Error('CBOR indefinite length not supported');
  if (p > b.length) throw new Error('CBOR ends early');
  switch (mt) {
    case 0: return [v, p];
    case 2: if (p + v > b.length) throw new Error('CBOR ends early'); return [b.subarray(p, p + v), p + v];
    case 3: if (p + v > b.length) throw new Error('CBOR ends early'); return [new TextDecoder('utf-8', { fatal: true }).decode(b.subarray(p, p + v)), p + v];
    case 4: { if (v > 4096) throw new Error('CBOR array too long'); const out: any[] = []; for (let i = 0; i < v; i++) { const [x, q] = cbor(b, p, depth + 1); out.push(x); p = q; } return [out, p]; }
    case 5: { if (v > 4096) throw new Error('CBOR map too long'); const out: Record<string, any> = {}; for (let i = 0; i < v; i++) { const [k, q] = cbor(b, p, depth + 1); const [x, q2] = cbor(b, q, depth + 1); out[String(k)] = x; p = q2; } return [out, p]; }
    default: throw new Error(`CBOR major type ${mt} not supported`);
  }
}
export function decodeCbor(b: Uint8Array): any { const [v, end] = cbor(b, 0); if (end !== b.length) throw new Error('trailing bytes after CBOR'); return v; }

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export interface SnpLaunchInputs {
  osImageHash: string; vcpus: number; vcpuType: string; guestFeatures: number;
  ovmfHash: Uint8Array; kernelHash: Uint8Array; initrdHash: Uint8Array; cmdline: string; hashesTableGpa: number; resetEip: number;
  sections: { gpa: number; size: number; type: number }[];
}

/**
 * Reads the launch inputs from vm_config and checks the OS image chain: os_image_hash = SHA-256(sha256sum file), and
 * that file lists SHA-256 of the measurement document. Throws with a plain reason if anything does not hold.
 */
export function launchInputs(vmConfig: any): SnpLaunchInputs {
  const doc = JSON.parse(String(vmConfig?.sev_snp_measurement ?? ''));
  const checksum = b64(String(doc.checksum_file ?? ''));
  const measCbor = b64(String(doc.measurement ?? ''));
  const osImageHash = bytesToHex(sha256(checksum));
  if (String(vmConfig.os_image_hash ?? '').toLowerCase() !== osImageHash) throw new Error('OS image hash does not match its checksum file');
  const listed = new TextDecoder().decode(checksum).split('\n').map((l) => l.trim().split(/\s+/)).find((p) => p[1] === 'measurement.snp.cbor')?.[0];
  if (listed?.toLowerCase() !== bytesToHex(sha256(measCbor))) throw new Error("the launch measurement document is not the one in the OS image's checksum file");
  const m = decodeCbor(measCbor);
  const bytes = (x: any, n: number | undefined, name: string) => { if (!(x instanceof Uint8Array) || (n !== undefined && x.length !== n)) throw new Error(`measurement document: bad ${name}`); return x; };
  const num = (x: any, name: string) => { if (typeof x !== 'number' || !Number.isSafeInteger(x) || x < 0) throw new Error(`measurement document: bad ${name}`); return x; };
  if (m.version !== 3) throw new Error(`measurement document version ${m.version} is not supported`);
  const vcpus = num(doc.vcpus, 'vcpus');
  if (vcpus < 1 || vcpus > 512) throw new Error('measurement document: bad vcpus');
  if (!Array.isArray(m.ovmf_sections) || m.ovmf_sections.length > 64) throw new Error('measurement document: bad ovmf_sections');
  return {
    osImageHash, vcpus, vcpuType: String(doc.vcpu_type ?? ''), guestFeatures: num(doc.guest_features, 'guest_features'),
    ovmfHash: bytes(m.ovmf_hash, 48, 'ovmf_hash'), kernelHash: bytes(m.kernel_hash, 32, 'kernel_hash'),
    initrdHash: m.initrd_hash instanceof Uint8Array && m.initrd_hash.length ? bytes(m.initrd_hash, 32, 'initrd_hash') : sha256(new Uint8Array()),
    cmdline: typeof m.cmdline === 'string' ? m.cmdline : '', hashesTableGpa: num(m.hashes_table_gpa, 'hashes_table_gpa'), resetEip: num(m.reset_eip, 'reset_eip'),
    sections: m.ovmf_sections.map((s: any) => ({ gpa: num(s.gpa, 'section gpa'), size: num(s.size, 'section size'), type: num(s.type, 'section type') })),
  };
}

// CPUID signature of the vCPU model QEMU presents (family, model, stepping).
function cpuSig(family: number, model: number, stepping: number): number {
  const [fl, fh] = family > 0xf ? [0xf, (family - 0xf) & 0xff] : [family, 0];
  return ((fh << 20) | (((model >> 4) & 0xf) << 16) | (fl << 8) | ((model & 0xf) << 4) | (stepping & 0xf)) >>> 0;
}
const VCPU_SIG: Record<string, [number, number, number]> = {
  epyc: [23, 1, 2], 'epyc-v1': [23, 1, 2], 'epyc-v2': [23, 1, 2], 'epyc-ibpb': [23, 1, 2], 'epyc-v3': [23, 1, 2], 'epyc-v4': [23, 1, 2],
  'epyc-rome': [23, 49, 0], 'epyc-rome-v1': [23, 49, 0], 'epyc-rome-v2': [23, 49, 0], 'epyc-rome-v3': [23, 49, 0],
  'epyc-milan': [25, 1, 1], 'epyc-milan-v1': [25, 1, 1], 'epyc-milan-v2': [25, 1, 1], 'epyc-genoa': [25, 17, 0], 'epyc-genoa-v1': [25, 17, 0],
};
/** SEV_FEATURES a launch may carry: SNPActive (bit 0, required) and SecureTSC (bit 9). */
export const ALLOWED_GUEST_FEATURES = 1 | (1 << 9);

const PAGE_NORMAL = 1, PAGE_VMSA = 2, PAGE_ZERO = 3, PAGE_SECRETS = 5, PAGE_CPUID = 6;
const VMSA_GPA = 0x0000fffffffff000;
const guid = (h: string) => hexToBytes(h);
const G_TABLE = guid('06d63894224fc94cb479a793d411fd21'), G_KERNEL = guid('3794e74dd2ab7f42b835d5b172d2045b');
const G_INITRD = guid('31f7ba442f3ad74b9af141e29169781d'), G_CMDLINE = guid('d82dd09720bd944caa78e7714d36ab2a');

function u64le(buf: Uint8Array, off: number, v: number) { new DataView(buf.buffer, buf.byteOffset).setBigUint64(off, BigInt(v), true); }

function vmsaPage(eip: number, sig: number, features: number): Uint8Array {
  const p = new Uint8Array(4096);
  const dv = new DataView(p.buffer);
  const seg = (o: number, sel: number, attr: number, limit: number, base: number) => { dv.setUint16(o, sel, true); dv.setUint16(o + 2, attr, true); dv.setUint32(o + 4, limit, true); dv.setBigUint64(o + 8, BigInt(base), true); };
  seg(0x0, 0, 0x93, 0xffff, 0); seg(0x10, 0xf000, 0x9b, 0xffff, (eip & 0xffff0000) >>> 0);
  for (const o of [0x20, 0x30, 0x40, 0x50]) seg(o, 0, 0x93, 0xffff, 0);
  seg(0x60, 0, 0, 0xffff, 0); seg(0x70, 0, 0x82, 0xffff, 0); seg(0x80, 0, 0, 0xffff, 0); seg(0x90, 0, 0x8b, 0xffff, 0);
  for (const [o, v] of [[0xd0, 0x1000], [0x148, 0x40], [0x158, 0x10], [0x160, 0x400], [0x168, 0xffff0ff0], [0x170, 2], [0x178, eip & 0xffff], [0x310, sig], [0x3b0, features], [0x3e8, 1]] as const) u64le(p, o, v);
  dv.setBigUint64(0x268, 0x0007040600070406n, true);
  dv.setUint32(0x408, 0x1f80, true); dv.setUint16(0x410, 0x037f, true);
  return sha384(p);
}

/** The SEV-SNP launch digest these inputs produce (48 bytes). Throws for inputs r0 does not know how to measure. */
export function expectedLaunchMeasurement(x: SnpLaunchInputs): Uint8Array {
  if ((x.guestFeatures & 1) === 0 || (x.guestFeatures & ~ALLOWED_GUEST_FEATURES) !== 0) throw new Error(`guest features ${x.guestFeatures.toString(16)} are not allowed`);
  const sigT = VCPU_SIG[x.vcpuType.trim().toLowerCase()];
  if (!sigT) throw new Error(`unknown vCPU type ${x.vcpuType.slice(0, 32)}`);
  let ld: Uint8Array = x.ovmfHash.slice();
  const info = new Uint8Array(0x70);
  const update = (type: number, gpa: number, contents: Uint8Array) => {
    info.fill(0); info.set(ld, 0); info.set(contents, 48);
    info[96] = 0x70; info[97] = 0; info[98] = type;
    u64le(info, 104, gpa);
    ld = sha384(info);
  };
  const Z = new Uint8Array(48);
  const entry = (g: Uint8Array, h: Uint8Array) => { const e = new Uint8Array(50); e.set(g); e[16] = 50; e.set(h, 18); return e; };
  const table = new Uint8Array(168);
  table.set(G_TABLE); table[16] = 168;
  table.set(entry(G_CMDLINE, sha256(enc.encode(x.cmdline.trim() + '\0'))), 18);
  table.set(entry(G_INITRD, x.initrdHash), 68);
  table.set(entry(G_KERNEL, x.kernelHash), 118);
  let pages = 0;
  for (const s of x.sections) {
    if (s.type === 1 || s.type === 4) {
      if (s.size % 4096 || s.size > 64 * 1024 * 1024) throw new Error('bad firmware section size');
      for (let i = 0; i < s.size; i += 4096) { update(PAGE_ZERO, s.gpa + i, Z); if (++pages > 20000) throw new Error('too many pages'); }
    } else if (s.type === 2) update(PAGE_SECRETS, s.gpa, Z);
    else if (s.type === 3) update(PAGE_CPUID, s.gpa, Z);
    else if (s.type === 0x10) {
      const page = new Uint8Array(4096);
      const off = x.hashesTableGpa & 0xfff;
      if (off + table.length > 4096) throw new Error('kernel hashes table crosses a page');
      page.set(table, off);
      update(PAGE_NORMAL, s.gpa, sha384(page));
    } else throw new Error(`unknown firmware section type ${s.type}`);
  }
  const sig = cpuSig(...sigT);
  const bsp = vmsaPage(0xfffffff0, sig, x.guestFeatures), ap = vmsaPage(x.resetEip, sig, x.guestFeatures);
  for (let i = 0; i < x.vcpus; i++) update(PAGE_VMSA, VMSA_GPA, i === 0 ? bsp : ap);
  return ld;
}

/** KDS paths for this report's VCEK, its product's cert chain and CRL (AMD Key Distribution Service). */
export function kdsPaths(report: Uint8Array, family: 'Milan' | 'Genoa' | 'Turin'): { vcek: string; chain: string; crl: string } {
  const t = report.subarray(0x180, 0x188);
  const chip = report.subarray(0x1a0, 0x1e0);
  const vcek = family === 'Turin'
    ? `Turin/${bytesToHex(chip.subarray(0, 8))}?fmcSPL=${t[0]}&blSPL=${t[1]}&teeSPL=${t[2]}&snpSPL=${t[3]}&ucodeSPL=${t[7]}`
    : `${family}/${bytesToHex(chip)}?blSPL=${t[0]}&teeSPL=${t[1]}&snpSPL=${t[6]}&ucodeSPL=${t[7]}`;
  return { vcek, chain: `${family}/cert_chain`, crl: `${family}/crl` };
}
/** Accepts only KDS paths of the shapes kdsPaths makes (for the gateway's proxy). */
export const KDS_PATH = /^(?:(?:Milan|Genoa|Turin)\/(?:cert_chain|crl)|Turin\/[0-9a-f]{16}\?fmcSPL=\d{1,3}&blSPL=\d{1,3}&teeSPL=\d{1,3}&snpSPL=\d{1,3}&ucodeSPL=\d{1,3}|(?:Milan|Genoa)\/[0-9a-f]{128}\?blSPL=\d{1,3}&teeSPL=\d{1,3}&snpSPL=\d{1,3}&ucodeSPL=\d{1,3})$/;
export const KDS_BASE = 'https://kdsintf.amd.com/vcek/v1/';

/** AMD key service files through r0 (the app and CLI): the path goes to r0's gateway inside OHTTP; AMD sees r0's server. */
export function relayedAmdFetcher(call: (path: string) => Promise<{ status: number; data: any }>): (path: string) => Promise<Uint8Array> {
  return async (path) => {
    const r = await call(`/attest/amd?path=${encodeURIComponent(path)}`);
    if (r.status !== 200 || typeof r.data?.file !== 'string') throw new Error(r.data?.error ?? `AMD key service unavailable (status ${r.status})`);
    return b64decode(r.data.file);
  };
}
/** Straight from AMD (CLI --direct, re-checks with --fresh). */
export function directAmdFetcher(fetchImpl: typeof fetch = fetch): (path: string) => Promise<Uint8Array> {
  return async (path) => {
    if (!KDS_PATH.test(path)) throw new Error('not an AMD key service path');
    const r = await fetchImpl(KDS_BASE + path);
    if (!r.ok) throw new Error(`AMD key service returned ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  };
}
