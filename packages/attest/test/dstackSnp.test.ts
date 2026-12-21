// dstack attestation on AMD SEV-SNP (NEAR AI Cloud, DeepSeek V4.1 Flash 1214, recorded 2026-12-20): parsing, the
// HOST_DATA binding, the OS image chain and the recomputed launch measurement; plus tampering and parser limits.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDstackSnp, snpFields, mrConfigHostData, parseMrConfig, launchInputs, expectedLaunchMeasurement, kdsPaths, KDS_PATH, decodeCbor, policyAllowsDebug, policyAllowsMigration } from '../src/dstackSnp.ts';
import { bytesToHex } from '../src/bytes.ts';

const dir = new URL('../../../tests/fixtures/near-snp/', import.meta.url);
const rep = JSON.parse(readFileSync(new URL('deepseek-1214-report.json', dir), 'utf8'));
const ma = rep.model_attestations[0];

describe('dstack SNP attestation', () => {
  const a = parseDstackSnp(ma.dstack_attestation);
  const f = snpFields(a.report);
  it('parses exactly, and both report_data copies hold the signing key and the nonce', () => {
    expect(a.certChain.length).toBe(0);
    expect(a.runtimeEvents).toBe(0);
    expect(bytesToHex(f.reportData)).toBe(ma.signing_public_key + ma.request_nonce);
    expect(bytesToHex(a.reportData)).toBe(bytesToHex(f.reportData));
    expect(f.version).toBe(5);
    expect(f.vmpl).toBe(0);
    expect(f.signingKey).toBe(0);
    expect(policyAllowsDebug(f.policy)).toBe(false);
    expect(policyAllowsMigration(f.policy)).toBe(false);
  });
  it('HOST_DATA is the hash of mr_config; mr_config names the compose hash of the attested app config', () => {
    expect(bytesToHex(mrConfigHostData(a.mrConfig))).toBe(bytesToHex(f.hostData));
    const mc = parseMrConfig(a.mrConfig);
    expect(mc.composeHash).toBe('ae58532f90da82a0ca72ed0acab8bcafa5c40b5172cc853eebed542f6919f311');
    expect(JSON.parse(a.vmConfig).mr_config).toBe(a.mrConfig);
    expect(mrConfigHostData(a.mrConfig + ' ')).not.toEqual(f.hostData);
  });
  it('recomputes the launch measurement from the OS image inputs', () => {
    const x = launchInputs(JSON.parse(a.vmConfig));
    expect(x.osImageHash).toBe('c85866a6d545383b7dfd3d8b87196b441a6db420074e7d63ba67bf1b8025785b');
    expect(bytesToHex(expectedLaunchMeasurement(x))).toBe(bytesToHex(f.measurement));
    // any change to what boots changes the digest
    expect(bytesToHex(expectedLaunchMeasurement({ ...x, cmdline: x.cmdline + ' debug' }))).not.toBe(bytesToHex(f.measurement));
    expect(bytesToHex(expectedLaunchMeasurement({ ...x, vcpus: x.vcpus - 1 }))).not.toBe(bytesToHex(f.measurement));
    expect(() => expectedLaunchMeasurement({ ...x, guestFeatures: 1 | (1 << 2) })).toThrow(/not allowed/);
    expect(() => expectedLaunchMeasurement({ ...x, vcpuType: 'host' })).toThrow(/unknown vCPU/);
  });
  it('a swapped measurement document or checksum file is refused', () => {
    const vc = JSON.parse(a.vmConfig);
    expect(() => launchInputs({ ...vc, os_image_hash: '00'.repeat(32) })).toThrow(/OS image hash/);
    const doc = JSON.parse(vc.sev_snp_measurement);
    const other = { ...doc, measurement: btoa(String.fromCharCode(0xa0)) };
    expect(() => launchInputs({ ...vc, sev_snp_measurement: JSON.stringify(other) })).toThrow(/checksum file/);
  });
  it('KDS paths for this Turin chip', () => {
    const p = kdsPaths(a.report, 'Turin');
    expect(p.vcek).toBe('Turin/f1a074e894fc1867?fmcSPL=1&blSPL=3&teeSPL=3&snpSPL=8&ucodeSPL=118');
    for (const x of Object.values(p)) expect(KDS_PATH.test(x)).toBe(true);
    for (const bad of ['Turin/../x', 'Turin/crl?x=1', 'Venice/crl', 'Turin/F1A0?fmcSPL=1', '']) expect(KDS_PATH.test(bad)).toBe(false);
  });
  it('parser refuses other shapes and limits', () => {
    expect(() => parseDstackSnp(ma.dstack_attestation + '00')).toThrow(/trailing/);
    expect(() => parseDstackSnp('0000')).toThrow(/not AMD SEV-SNP/);
    expect(() => parseDstackSnp(ma.dstack_attestation.slice(0, 2000))).toThrow(/ends early/);
    expect(() => parseDstackSnp('zz')).toThrow(/hex/);
    expect(() => decodeCbor(new Uint8Array([0x9f]))).toThrow(/indefinite/);
    expect(() => decodeCbor(new Uint8Array([0x5a, 0xff, 0xff, 0xff, 0xff]))).toThrow(/ends early/);
  });
});
