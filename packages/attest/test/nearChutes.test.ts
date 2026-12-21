// The full NEAR check on a recorded report of a model the provider serves at a second TEE provider (chutes):
// moonshotai/kimi-k3, 2026-12-20, with Intel collateral recorded the same minute.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { sha256 } from '@noble/hashes/sha2.js';
import { verifyNearReport, type NearVerifyOptions } from '../src/near.ts';
import { bytesToHex } from '../src/bytes.ts';
import { CHUTES_MEASUREMENTS } from '../src/chutesMeasurements.ts';

const dir = new URL('../../../tests/fixtures/near-chutes/', import.meta.url);
const report = JSON.parse(readFileSync(new URL('kimi-k3-report.json', dir), 'utf8'));
const col = JSON.parse(readFileSync(new URL('collateral.json', dir), 'utf8'));
const NONCE = readFileSync(new URL('nonce.txt', dir), 'utf8').trim();
let gpuNonce = '';
const opts = (x: Partial<NearVerifyOptions> = {}): NearVerifyOptions => ({
  nonce: NONCE, model: 'moonshotai/kimi-k3', now: col.recordedAt, engineBlocks: [],
  fetchCollateral: async (q) => col.collateral[bytesToHex(sha256(q))] ?? col.collateral,
  verifyGpu: async (payload, n) => { gpuNonce = n; expect(JSON.parse(payload).evidence_list).toHaveLength(8); return { ok: true, detail: 'test: GPUs accepted', by: 'test' }; },
  ...x,
});
const status = (v: any, id: string) => v.checks.find((c: any) => c.id === id)?.status;
const clone = () => JSON.parse(JSON.stringify(report));

describe('NEAR model served at chutes', () => {
  it('verifies the hardware, nonce, key, VM image and GPUs, but is never sendable', async () => {
    const v = await verifyNearReport(report, opts());
    for (const id of ['report', 'intel', 'debug', 'fresh', 'binding', 'tls', 'compose', 'gpu-nonce', 'gpu']) expect(status(v, id), id).toBe('pass');
    expect(v.checks.find((c) => c.id === 'compose')?.detail).toMatch(/VM image 1\.5\.0, 8xb300 \[10\.2\.1, flat-252c-2304g\]/);
    expect(status(v, 'code')).toBe('warn');
    expect(status(v, 'e2ee')).toBe('fail');
    expect(v.state).toBe('failed');
    expect(v.identity?.e2eeKey).toBeUndefined();
    expect(v.identity?.gpuCount).toBe(8);
    // GPU reports are checked against report_data[0:32], which commits to our nonce and the key
    expect(gpuNonce).toBe(bytesToHex(sha256(new TextEncoder().encode(NONCE + report.model_attestations[0].e2e_pubkey))));
  });
  it('another nonce: not fresh, GPUs not checked', async () => {
    const v = await verifyNearReport(report, opts({ nonce: '11'.repeat(32) }));
    expect(status(v, 'fresh')).toBe('fail');
    expect(status(v, 'binding')).toBe('fail');
    expect(status(v, 'gpu-nonce')).toBe('fail');
  });
  it('a swapped key: not bound', async () => {
    const r = clone();
    const k = r.model_attestations[0].e2e_pubkey;
    r.model_attestations[0].e2e_pubkey = (k[0] === 'A' ? 'B' : 'A') + k.slice(1);
    const v = await verifyNearReport(r, opts());
    expect(status(v, 'binding')).toBe('fail');
  });
  it('another model name: refused', async () => {
    const v = await verifyNearReport(report, opts({ model: 'moonshotai/kimi-k2.6' }));
    expect(status(v, 'report')).toBe('fail');
    expect(v.state).toBe('failed');
  });
  it('a quote byte changed: Intel signature fails', async () => {
    const r = clone();
    const q = Uint8Array.from(atob(r.model_attestations[0].quote_b64), (c) => c.charCodeAt(0));
    q[200] ^= 1;
    r.model_attestations[0].quote_b64 = btoa(String.fromCharCode(...q));
    const v = await verifyNearReport(r, opts());
    expect(status(v, 'intel')).toBe('fail');
  });
  it('a VM image r0 has not pinned fails, the provider\'s own "verified" flag is ignored', async () => {
    const saved = CHUTES_MEASUREMENTS.splice(0, CHUTES_MEASUREMENTS.length);
    try {
      const v = await verifyNearReport(report, opts());
      expect(report.model_attestations[0].verified).toBe(true);
      expect(status(v, 'compose')).toBe('fail');
    } finally { CHUTES_MEASUREMENTS.push(...saved); }
  });
  it('a certificate whose key is not in the quote is only a warning', async () => {
    const r = clone();
    delete r.model_attestations[0].certificate_b64;
    expect(status(await verifyNearReport(r, opts()), 'tls')).toBe('warn');
  });
});

describe('catalog reason for a chutes model', () => {
  it('says the enclave verified and why it is still not listed', async () => {
    const { failReason } = await import('../../gateway/src/upstream/near.ts');
    const v = await verifyNearReport(report, opts());
    expect(failReason(v)).toMatch(/^enclave verified at a second provider \(Intel TDX, VM image 1\.5\.0, 8xb300 \[10\.2\.1, flat-252c-2304g\], 8 GPUs; model code not measured\), but not listed: the provider's gateway encrypts/);
  });
});
