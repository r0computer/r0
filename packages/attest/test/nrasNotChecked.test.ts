// U-nraskey: when NVIDIA's check service refuses r0 (it may start asking for an API key), a real NEAR report must come
// out "not checked yet" (state failed, nothing sent, NVIDIA's reason in the summary), never "partly verified".
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { sha256 } from '@noble/hashes/sha2.js';
import { verifyNearReport } from '../src/near.ts';
import { bytesToHex } from '../src/bytes.ts';
import { nrasAnswer, nrasNotChecked, nrasRefusalFor, NRAS_KEY_REQUIRED, NRAS_KEY_REJECTED, NRAS_REFUSED } from '../src/nvidia.ts';

const dir = new URL('./fixtures/', import.meta.url);
const report = JSON.parse(fs.readFileSync(new URL('near-qwen3.8-27b-ed25519.json', dir), 'utf8'));
const col = JSON.parse(fs.readFileSync(new URL('near-collateral.json', dir), 'utf8'));
const base = { nonce: report.model_attestations[0].request_nonce as string, model: 'Qwen/Qwen3.8-27B', now: col.recordedAt,
  fetchCollateral: async (q: Uint8Array) => col.collateral[bytesToHex(sha256(q))] };
const check = (verifyGpu: () => Promise<any>) => verifyNearReport(report, { ...base, verifyGpu });

describe('NVIDIA refuses r0 (U-nraskey)', () => {
  it('both refusals start with the same plain sentence', () => {
    for (const m of [NRAS_KEY_REQUIRED, NRAS_KEY_REJECTED]) expect(m.startsWith(NRAS_REFUSED + ':')).toBe(true);
    expect(nrasRefusalFor(401, false)?.message).toBe(NRAS_KEY_REQUIRED);
    expect(nrasRefusalFor(403, true)?.message).toBe(NRAS_KEY_REJECTED);
    for (const s of [200, 400, 429, 500, 503]) expect(nrasRefusalFor(s, true)).toBeUndefined();
  });
  it('a refusal makes a real report "not checked yet": failed, with NVIDIA\'s reason, no check marked failed', async () => {
    const v = await check(async () => nrasAnswer(401, { message: 'unauthorized' }));
    expect(v.state).not.toBe('failed'); // the shared check itself only warns
    const gpu = v.checks.find((c) => c.id === 'gpu')!;
    expect(gpu.status).toBe('warn');
    expect(nrasNotChecked(v)).toBe(NRAS_KEY_REQUIRED);
    expect(v.state).toBe('failed');
    expect(v.summary).toBe(`Not checked yet: ${NRAS_KEY_REQUIRED}`);
    expect(v.checks.some((c) => c.status === 'fail')).toBe(false);
  });
  it('NVIDIA down (5xx) or any other GPU error stays "could not be checked", as before', async () => {
    const v = await check(async () => nrasAnswer(503, {}));
    const before = v.state;
    expect(nrasNotChecked(v)).toBeUndefined();
    expect(v.state).toBe(before);
  });
  it('a GPU check that passed or failed, a result that already failed, and demo results are left alone', async () => {
    const ok = await check(async () => ({ ok: true, detail: 'ok', by: 'test' }));
    const s = ok.state;
    expect(nrasNotChecked(ok)).toBeUndefined();
    expect(ok.state).toBe(s);
    const bad = await check(async () => ({ ok: false, detail: 'NVIDIA said no', by: 'test' }));
    expect(nrasNotChecked(bad)).toBeUndefined();
    expect(bad.state).toBe('failed');
    const refused = { state: 'failed', summary: 'x', checks: [{ id: 'gpu', status: 'warn', detail: `GPUs could not be checked: ${NRAS_KEY_REQUIRED}` }, { id: 'debug', status: 'fail' }] };
    expect(nrasNotChecked(refused)).toBeUndefined();
    expect(refused.summary).toBe('x');
    expect(nrasNotChecked({ state: 'demo', summary: 'd', checks: [{ id: 'gpu', status: 'warn', detail: NRAS_KEY_REQUIRED }] })).toBeUndefined();
  });
});
