// The full NEAR check on a recorded AMD SEV-SNP model report (DeepSeek V4.1 Flash 1214, 2026-12-20) with AMD's
// key service files recorded the same day: what passes, and that each binding fails when its input is changed.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { verifyNearReport, type NearVerifyOptions } from '../src/near.ts';
import { recorder, replayEvidence, type Evidence } from '../src/evidence.ts';

const dir = new URL('../../../tests/fixtures/near-snp/', import.meta.url);
const report = JSON.parse(readFileSync(new URL('deepseek-1214-report.json', dir), 'utf8'));
const meta = JSON.parse(readFileSync(new URL('meta.json', dir), 'utf8'));
const files: Record<string, Uint8Array> = {
  'Turin/f1a074e894fc1867?fmcSPL=1&blSPL=3&teeSPL=3&snpSPL=8&ucodeSPL=118': new Uint8Array(readFileSync(new URL('vcek.der', dir))),
  'Turin/cert_chain': new Uint8Array(readFileSync(new URL('chain.pem', dir))),
  'Turin/crl': new Uint8Array(readFileSync(new URL('crl.der', dir))),
};
const fetchAmd = async (p: string) => { const f = files[p]; if (!f) throw new Error(`unexpected path ${p}`); return f; };
const now = Math.floor(Date.parse(meta.capturedAt) / 1000);
const opts = (x: Partial<NearVerifyOptions> = {}): NearVerifyOptions => ({
  nonce: meta.nonce, model: meta.model, now, fetchAmd, engineBlocks: [],
  fetchCollateral: async () => { throw new Error('no Intel quote here'); },
  verifyGpu: async () => ({ ok: true, detail: 'test: GPUs accepted', by: 'test' }), ...x,
});
const status = (v: any, id: string) => v.checks.find((c: any) => c.id === id)?.status;
const clone = () => JSON.parse(JSON.stringify(report));

describe('NEAR model on AMD SEV-SNP', () => {
  it('passes every binding check and names the enclave', async () => {
    const v = await verifyNearReport(report, opts());
    for (const id of ['report', 'amd', 'debug', 'fresh', 'binding', 'ohttp-key', 'eventlog', 'compose', 'gpu-nonce', 'gpu']) expect(status(v, id), id).toBe('pass');
    expect(v.state).not.toBe('failed');
    expect(v.identity).toMatchObject({ teeType: 'AMD SEV-SNP + NVIDIA confidential GPU', composeHash: 'ae58532f90da82a0ca72ed0acab8bcafa5c40b5172cc853eebed542f6919f311', osImageHash: 'c85866a6d545383b7dfd3d8b87196b441a6db420074e7d63ba67bf1b8025785b', e2eeKey: report.model_attestations[0].signing_public_key });
    expect(v.identity?.snpPlatform?.family).toBe('Turin');
  });
  it('another nonce: not fresh', async () => {
    const v = await verifyNearReport(report, opts({ nonce: '11'.repeat(32) }));
    expect(status(v, 'fresh')).toBe('fail');
    expect(status(v, 'gpu-nonce')).toBe('fail');
    expect(v.state).toBe('failed');
  });
  it('a key the report does not name: not bound, so nothing would be encrypted to it', async () => {
    const r = clone(); r.model_attestations[0].signing_public_key = 'ab'.repeat(32); r.model_attestations[0].signing_address = undefined;
    const v = await verifyNearReport(r, opts());
    expect(status(v, 'binding')).toBe('fail');
    expect(v.identity?.e2eeKey).toBeUndefined();
  });
  it('a different app configuration than the one AMD signed: compose fails', async () => {
    const r = clone(); r.model_attestations[0].info.tcb_info.app_compose = r.model_attestations[0].info.tcb_info.app_compose.replace('deepseek', 'deepseak');
    expect(status(await verifyNearReport(r, opts()), 'compose')).toBe('fail');
  });
  it('a changed report byte: AMD signature fails', async () => {
    const r = clone(); const h: string = r.model_attestations[0].dstack_attestation;
    r.model_attestations[0].dstack_attestation = h.slice(0, 8 + 0x90 * 2) + (h[8 + 0x90 * 2] === '0' ? '1' : '0') + h.slice(9 + 0x90 * 2);
    const v = await verifyNearReport(r, opts());
    expect(status(v, 'amd')).toBe('fail');
    expect(v.state).toBe('failed');
  });
  it('a changed boot input (vm_config) no longer recomputes to the signed measurement', async () => {
    const r = clone(); const h: string = r.model_attestations[0].dstack_attestation;
    const needle = Buffer.from('\\"vcpus\\":192').toString('hex'); // inside the escaped measurement JSON
    const i = h.indexOf(needle);
    expect(i).toBeGreaterThan(0);
    r.model_attestations[0].dstack_attestation = h.slice(0, i) + Buffer.from('\\"vcpus\\":191').toString('hex') + h.slice(i + needle.length);
    expect(status(await verifyNearReport(r, opts()), 'eventlog')).toBe('fail');
  });
  it('without access to AMD key service files it fails closed', async () => {
    const v = await verifyNearReport(report, opts({ fetchAmd: undefined }));
    expect(status(v, 'amd')).toBe('fail');
    expect(v.state).toBe('failed');
  });
  it('evidence keeps the AMD files, and replays offline to the same result', async () => {
    const rec = recorder(async () => { throw new Error('none'); }, undefined, fetchAmd);
    const v = await verifyNearReport(report, opts({ fetchAmd: rec.fetchAmd, verifyGpu: undefined }));
    const e: Evidence = { v: 1, kind: 'r0-attestation-evidence', format: 'near', provider: 'near-ai', model: meta.model, nonce: meta.nonce, capturedAt: meta.capturedAt, report, ...rec.captured() };
    expect(Object.keys(e.amd ?? {}).length).toBe(3);
    const again = await replayEvidence(JSON.parse(JSON.stringify(e)));
    expect(again.checks.map((c) => [c.id, c.status])).toEqual(v.checks.map((c) => [c.id, c.status]));
  });
});
