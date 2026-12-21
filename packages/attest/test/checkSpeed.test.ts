// U5: the NVIDIA check starts as soon as the report is here (parallel with Intel's), and quotes from one platform
// share one collateral fetch. Same checks, same order, same verdicts as before; evidence still per quote.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { sha256 } from '@noble/hashes/sha2.js';
import { verifyNearReport } from '../src/near.ts';
import { perPlatform, platformKey } from '../src/dcap.ts';
import { recorder } from '../src/evidence.ts';
import { bytesToHex, hexToBytes } from '../src/bytes.ts';

const dir = new URL('./fixtures/', import.meta.url);
const report = JSON.parse(fs.readFileSync(new URL('near-qwen3.8-27b-ed25519.json', dir), 'utf8'));
const col = JSON.parse(fs.readFileSync(new URL('near-collateral.json', dir), 'utf8'));
const NONCE = report.model_attestations[0].request_nonce as string;
const MODEL = 'Qwen/Qwen3.8-27B';
const recorded = async (q: Uint8Array) => { const c = col.collateral[bytesToHex(sha256(q))]; if (!c) throw new Error('no recorded collateral'); return c; };
const base = { nonce: NONCE, model: MODEL, now: col.recordedAt };
const gpuOk = async () => ({ ok: true, detail: 'ok', by: 'test' });

describe('model check speed (U5)', () => {
  it('starts the GPU check before Intel collateral has arrived; checks and order unchanged', async () => {
    const events: string[] = [];
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    const slowCollateral = async (q: Uint8Array) => { events.push('collateral asked'); await gate; return recorded(q); };
    const verifyGpu = async () => { events.push('gpu started'); release(); return gpuOk(); };
    const fast = await verifyNearReport(report, { ...base, fetchCollateral: recorded, verifyGpu: async () => { await new Promise((r) => setTimeout(r, 1)); return gpuOk(); } });
    const r = await verifyNearReport(report, { ...base, fetchCollateral: slowCollateral, verifyGpu });
    expect(events.slice(0, 2)).toEqual(['gpu started', 'collateral asked']);
    expect(r.checks.map((c) => [c.id, c.status])).toEqual(fast.checks.map((c) => [c.id, c.status]));
    expect(r.checks.find((c) => c.id === 'gpu')?.status).toBe('pass');
  });
  it('a GPU check that throws early is still recorded as "could not check" (warn), not lost', async () => {
    const r = await verifyNearReport(report, { ...base, fetchCollateral: recorded, verifyGpu: async () => { throw new Error('down'); } });
    const g = r.checks.find((c) => c.id === 'gpu')!;
    expect(g.status).toBe('warn');
    expect(g.detail).toMatch(/could not be checked: down/);
  });
  it('GPU evidence for another nonce is never sent to NVIDIA', async () => {
    const other = JSON.parse(JSON.stringify(report));
    const p = JSON.parse(other.model_attestations[0].nvidia_payload); p.nonce = 'cd'.repeat(32);
    other.model_attestations[0].nvidia_payload = JSON.stringify(p);
    let called = 0;
    const r = await verifyNearReport(other, { ...base, fetchCollateral: recorded, verifyGpu: async () => { called++; return gpuOk(); } });
    expect(called).toBe(0);
    expect(r.checks.find((c) => c.id === 'gpu-nonce')?.status).toBe('fail');
  });
  it('the model quote and its deploy-log quote (same platform) cost one collateral fetch; evidence keeps both', async () => {
    const ma = report.model_attestations[0];
    expect(platformKey(hexToBytes(ma.intel_quote))).toBe(platformKey(hexToBytes(ma.compose_manager_attestation.quote)));
    let fetches = 0;
    const rec = recorder(perPlatform(async (q) => { fetches++; return recorded(q); }), { fetch: async () => { throw new Error('none'); }, verify: async () => ({ ok: false, detail: '' }) as any });
    const r = await verifyNearReport(report, { ...base, fetchCollateral: rec.fetchCollateral });
    expect(fetches).toBe(1);
    expect(r.checks.find((c) => c.id === 'intel')?.status).not.toBe('fail');
    expect(r.checks.find((c) => c.id === 'code')?.status).toBe('pass');
    expect(Object.keys(rec.captured().collateral).length).toBe(2);
  });
  it('a failed collateral fetch is not remembered (the next quote asks again)', async () => {
    let n = 0;
    const f = perPlatform(async () => { n++; if (n === 1) throw new Error('busy'); return 'ok'; });
    const q = hexToBytes(report.model_attestations[0].intel_quote);
    await expect(f(q)).rejects.toThrow('busy');
    expect(await f(q)).toBe('ok');
    expect(n).toBe(2);
  });
});
