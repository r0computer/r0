import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { sha256 } from '@noble/hashes/sha2.js';
import { verifyNearReport, identityMeasurement } from '../src/near.ts';
import { bytesToHex } from '../src/bytes.ts';

const dir = new URL('./fixtures/', import.meta.url);
const report = JSON.parse(fs.readFileSync(new URL('near-qwen3.8-27b-ed25519.json', dir), 'utf8'));
const col = JSON.parse(fs.readFileSync(new URL('near-collateral.json', dir), 'utf8'));
const NONCE = report.model_attestations[0].request_nonce as string;
const MODEL = 'Qwen/Qwen3.8-27B';
const fetchCollateral = async (q: Uint8Array) => {
  const c = col.collateral[bytesToHex(sha256(q))];
  if (!c) throw new Error('no recorded collateral');
  return c;
};
const base = { nonce: NONCE, model: MODEL, fetchCollateral, now: col.recordedAt };
const clone = () => JSON.parse(JSON.stringify(report));
const st = (r: any, id: string) => r.checks.find((c: any) => c.id === id)?.status;

describe('NEAR AI recorded real attestation (2026-12-19)', () => {
  it('verifies all hardware/software checks; GPU unchecked => degraded', async () => {
    const r = await verifyNearReport(report, base);
    const bad = r.checks.filter((c) => c.status === 'fail');
    expect(bad).toEqual([]);
    for (const id of ['intel', 'debug', 'fresh', 'binding', 'ohttp-key', 'eventlog', 'compose', 'code', 'gpu-nonce']) expect(st(r, id)).toBe('pass');
    expect(st(r, 'gpu')).toBe('warn');
    expect(r.state).toBe('degraded');
    expect(r.identity?.ohttpKeyConfig).toMatch(/^010020/);
    expect(r.identity?.gpuCount).toBe(8);
    expect(r.identity?.e2eeKey).toBe(report.model_attestations[0].signing_public_key);
  });
  it('is fully verified when the GPU verifier passes and measurement is known', async () => {
    const m = (await verifyNearReport(report, base)).identity!.measurement;
    const r = await verifyNearReport(report, { ...base, verifyGpu: async () => ({ ok: true, detail: 'ok', by: 'test' }), knownMeasurements: new Set([m]) });
    expect(r.state).toBe('verified');
    expect(r.summary).toMatch(/hardware enclave/);
  });
  it('fails on a different nonce (replay)', async () => {
    const r = await verifyNearReport(report, { ...base, nonce: 'ab'.repeat(32) });
    expect(st(r, 'fresh')).toBe('fail');
    expect(r.state).toBe('failed');
  });
  it('fails if the OHTTP key config is swapped (MITM key substitution)', async () => {
    const t = clone();
    const kc = t.model_attestations[0].ohttp_attestation.key_config as string;
    t.model_attestations[0].ohttp_attestation.key_config = kc.slice(0, 10) + (kc[10] === '0' ? '1' : '0') + kc.slice(11);
    const r = await verifyNearReport(t, base);
    expect(st(r, 'ohttp-key')).toBe('fail');
    expect(r.identity?.ohttpKeyConfig).toBeUndefined();
  });
  it('fails if the quote bytes are altered (Intel signature)', async () => {
    const t = clone();
    const q = t.model_attestations[0].intel_quote as string;
    const i = (48 + 140) * 2; // inside MRTD
    t.model_attestations[0].intel_quote = q.slice(0, i) + (q[i] === 'a' ? 'b' : 'a') + q.slice(i + 1);
    const r = await verifyNearReport(t, base);
    expect(st(r, 'intel')).toBe('fail');
    expect(r.state).toBe('failed');
  });
  it('fails if app compose is edited', async () => {
    const t = clone();
    t.model_attestations[0].info.tcb_info.app_compose += ' ';
    expect(st(await verifyNearReport(t, base), 'compose')).toBe('fail');
  });
  it('fails if the deploy log is edited', async () => {
    const t = clone();
    t.model_attestations[0].compose_manager_attestation.actions[0].commit = 'deadbeef';
    expect(st(await verifyNearReport(t, base), 'code')).toBe('fail');
  });
  it('fails cleanly for a model without enclave report', async () => {
    const r = await verifyNearReport({ error: { message: 'Tinfoil model not pinned' } }, base);
    expect(r.state).toBe('failed');
    expect(r.checks[0].detail).toMatch(/not pinned/);
  });
  it('fails when collateral cannot be fetched', async () => {
    const r = await verifyNearReport(report, { ...base, fetchCollateral: async () => { throw new Error('offline'); } });
    expect(st(r, 'intel')).toBe('fail');
  });
  it('measurement is stable', () => {
    expect(identityMeasurement('a', ['b', 'c', 'd'], 'e')).toHaveLength(64);
  });
});

// Item 55: relayed attestation. A relay (or a hostile gateway) can forward a genuine report from a real enclave, but
// it cannot make that report name its own key or the browser's fresh nonce, so the browser never encrypts to it.
describe('relayed attestation fails (real NEAR report)', () => {
  it('a genuine report relayed with the relay\'s own encryption key: key binding fails, no key is used', async () => {
    const t = clone();
    t.model_attestations[0].signing_public_key = 'cd'.repeat(32);
    const r = await verifyNearReport(t, base);
    expect(st(r, 'binding')).toBe('fail');
    expect(r.state).toBe('failed');
    expect(r.identity?.e2eeKey).toBeUndefined();
  });
  it('a genuine report relayed from an earlier session (old nonce): freshness fails', async () => {
    const r = await verifyNearReport(clone(), { ...base, nonce: NONCE.replace(/^../, NONCE.startsWith('00') ? '11' : '00') });
    expect(st(r, 'fresh')).toBe('fail');
    expect(r.state).toBe('failed');
  });
  it('a genuine report relayed from another model: the model check fails', async () => {
    const r = await verifyNearReport(clone(), { ...base, model: 'z-ai/glm-5.3-flash' });
    expect(st(r, 'report')).toBe('fail');
    expect(r.state).toBe('failed');
  });
});
