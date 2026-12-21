// P6b: Chutes models checked directly, on evidence recorded live 2026-12-20 (an instance on a VM image before 1.6.0
// and one on 1.6.0, which names its workload), with Intel collateral recorded the same day.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { sha256 } from '@noble/hashes/sha2.js';
import { verifyNearReport, type NearVerifyOptions } from '../src/near.ts';
import { bytesToHex } from '../src/bytes.ts';
import { chutesN, workloadReportData, versionAtLeast } from '../src/chutesDirect.ts';

const dir = new URL('./fixtures/chutes/', import.meta.url);
const load = (f: string) => JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
const GEMMA = 'b7b1b4f3-284f-52f6-99c1-65097fab1ad5', DS = '567d2b06-2bd7-5df8-9d45-a4164743116c';
const fx: Record<string, { ev: any; col: any; nonce: string; model: string }> = {
  [GEMMA]: { ev: load(`chutes-evidence-${GEMMA}.json`), col: load(`collateral-${GEMMA}.json`), nonce: '80fbbb86e4969b147194a1f70aff337e0f98db9fb0333277646711cd527e595a', model: 'chutes/google/gemma-4-26B-A4B-it-TEE' },
  [DS]: { ev: load(`chutes-evidence-${DS}.json`), col: load(`collateral-${DS}.json`), nonce: '4c631661ce5c0d1dcde9b873b162430b82fc1d35f3ea65ed914e73b9004897f5', model: 'chutes/deepseek-ai/DeepSeek-V4.1-Flash-1214-TEE' },
};
const digests = load('image-digests.json').items.flatMap((x: any) => x.chute_id === DS ? x.versions : []);
let gpuNonce: string | undefined;
const opts = (c: string, x: Partial<NearVerifyOptions> = {}): NearVerifyOptions => ({
  nonce: fx[c].nonce, model: fx[c].model, now: fx[c].col.recordedAt, engineBlocks: [],
  fetchCollateral: async (q) => fx[c].col.collateral[bytesToHex(sha256(q))],
  verifyGpu: async (_p, n) => { gpuNonce = n; return { ok: true, detail: 'test: GPUs accepted', by: 'test' }; },
  ...x,
});
const wrap = (c: string, e: any, extra: any = {}) => ({ provider: 'chutes', model: fx[c].model, chute_id: c, evidence: e, ...extra });
const status = (v: any, id: string) => v.checks.find((k: any) => k.id === id)?.status;
const pre = () => JSON.parse(JSON.stringify(fx[GEMMA].ev.evidence[0]));
const v16 = () => JSON.parse(JSON.stringify(fx[DS].ev.evidence.find((e: any) => e.workload)));

describe('Chutes direct (P6b)', () => {
  it('VM image before 1.6.0: hardware, image, certificate and freshness pass; model identity is a note; no key yet, so not sendable', async () => {
    gpuNonce = undefined;
    const e = pre();
    const v = await verifyNearReport(wrap(GEMMA, e), opts(GEMMA));
    for (const id of ['report', 'intel', 'debug', 'compose', 'tls', 'fresh', 'gpu-nonce', 'gpu']) expect(status(v, id), id + ': ' + v.checks.find((k) => k.id === id)?.detail).toBe('pass');
    expect(status(v, 'workload')).toBe('warn');
    expect(v.checks.find((c) => c.id === 'workload')?.detail).toMatch(/stated by the provider/);
    expect(status(v, 'binding')).toBe('skip');
    expect(v.provider).toBe('chutes');
    expect(v.state).toBe('degraded');
    expect(v.identity?.e2eeKey).toBeUndefined();
    // GPUs are checked against report_data[0:32], which commits to our nonce and the instance key
    expect(gpuNonce).toMatch(/^[0-9a-f]{64}$/);
  });
  it('another nonce, a forged signature or a different signed quote: not fresh', async () => {
    expect(status(await verifyNearReport(wrap(GEMMA, pre()), opts(GEMMA, { nonce: '11'.repeat(32) })), 'fresh')).toBe('fail');
    const bad = pre(); bad.signature = bad.signature.replace(/^.{8}/, 'AAAAAAAA');
    expect(status(await verifyNearReport(wrap(GEMMA, bad), opts(GEMMA)), 'fresh')).toBe('fail');
    const other = pre(); other.attested_body = fx[GEMMA].ev.evidence[1].attested_body;
    expect(status(await verifyNearReport(wrap(GEMMA, other), opts(GEMMA)), 'fresh')).toBe('fail');
  });
  it('a wrong instance key fails the binding; the device never gets a key to send to', async () => {
    const e = pre();
    const pk = btoa(String.fromCharCode(...new Uint8Array(1184).fill(7)));
    const v = await verifyNearReport(wrap(GEMMA, e, { instance: { instance_id: e.instance_id, e2e_pubkey: pk } }), opts(GEMMA));
    expect(status(v, 'binding')).toBe('fail');
    expect(v.state).toBe('failed');
    expect(v.identity?.e2eeKey).toBeUndefined();
  });
  it('an old image cannot claim a workload (layout comes from the measured image, not from the evidence)', async () => {
    const e = pre(); e.workload = { image_digest: 'sha256:' + '00'.repeat(32), chute_id: GEMMA, config_id: 'x' };
    expect(status(await verifyNearReport(wrap(GEMMA, e), opts(GEMMA)), 'workload')).toBe('fail');
  });
  it('VM image 1.6.0: the report names the chute and its image, checked against the published list', async () => {
    const v = await verifyNearReport(wrap(DS, v16(), { image_digests: digests }), opts(DS));
    for (const id of ['intel', 'compose', 'tls', 'fresh']) expect(status(v, id), id).toBe('pass');
    expect(v.checks.find((c) => c.id === 'compose')?.detail).toMatch(/VM image 1\.6\.0/);
    expect(status(v, 'workload')).toBe('pass');
    expect(status(v, 'binding')).toBe('skip');
    expect(status(v, 'gpu-nonce')).toBe('skip'); // the GPU nonce includes the instance key
    expect(status(v, 'nvswitch')).toBe('skip');
    expect(v.identity?.e2eeKey).toBeUndefined();
  });
  it('1.6.0: another chute, an unlisted image or a missing workload fail', async () => {
    const other = await verifyNearReport({ ...wrap(DS, v16(), { image_digests: digests }), chute_id: GEMMA }, opts(DS));
    expect(status(other, 'workload')).toBe('fail');
    const unlisted = await verifyNearReport(wrap(DS, v16(), { image_digests: [{ version: 'x', image_digest: 'sha256:' + '11'.repeat(32) }] }), opts(DS));
    expect(status(unlisted, 'workload')).toBe('fail');
    const e = v16(); e.workload = null;
    expect(status(await verifyNearReport(wrap(DS, e), opts(DS)), 'workload')).toBe('fail');
  });
  it('GPU count: none, or more than the machine has, fails the image check', async () => {
    const none = pre(); none.gpu_evidence = [];
    expect(status(await verifyNearReport(wrap(GEMMA, none), opts(GEMMA)), 'compose')).toBe('fail');
    const many = pre(); many.gpu_evidence = Array(9).fill(many.gpu_evidence[0]);
    expect(status(await verifyNearReport(wrap(GEMMA, many), opts(GEMMA)), 'compose')).toBe('fail');
  });
  it('helpers: layout hash, n and version order', () => {
    const n = chutesN('ab'.repeat(32), 'cGs=');
    expect(bytesToHex(n)).toBe(bytesToHex(sha256(new TextEncoder().encode('ab'.repeat(32) + 'cGs='))));
    const w = { image_digest: 'sha256:' + '22'.repeat(32), chute_id: 'c', config_id: 'k' };
    expect(workloadReportData(n, w, 'g', 's')).toMatch(/^[0-9a-f]{64}$/);
    expect(workloadReportData(n, w, 'g', 's')).not.toBe(workloadReportData(n, { ...w, chute_id: 'd' }, 'g', 's'));
    expect(versionAtLeast('1.6.0', '1.6.0')).toBe(true); expect(versionAtLeast('1.10.0', '1.6.0')).toBe(true); expect(versionAtLeast('1.5.9', '1.6.0')).toBe(false);
  });
});
