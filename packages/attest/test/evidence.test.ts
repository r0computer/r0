import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { replayEvidence, recorder, validEvidence, type Evidence } from '../src/evidence.ts';
import { makeMockReport } from '../src/mock.ts';
import { randomBytes } from '../src/bytes.ts';
import { generateXWingServerKey } from '../src/ohttp.ts';
import { bytesToHex, hexToBytes } from '../src/bytes.ts';
import { sha256 } from '@noble/hashes/sha2.js';

const dir = new URL('./fixtures/', import.meta.url);
const report = JSON.parse(fs.readFileSync(new URL('near-qwen3.8-27b-ed25519.json', dir), 'utf8'));
const col = JSON.parse(fs.readFileSync(new URL('near-collateral.json', dir), 'utf8'));
const nras = JSON.parse(fs.readFileSync(new URL('nras-qwen.json', dir), 'utf8'));
const NONCE = report.model_attestations[0].request_nonce as string;
const st = (r: any, id: string) => r.checks.find((c: any) => c.id === id)?.status;
const ev = (over: Partial<Evidence> = {}): Evidence => ({
  v: 1, kind: 'r0-attestation-evidence', format: 'near', provider: 'near-ai', model: 'Qwen/Qwen3.8-27B', nonce: NONCE,
  capturedAt: new Date(col.recordedAt * 1000).toISOString(), report, collateral: col.collateral, ...over,
});

describe('attestation evidence', () => {
  it('replays a recorded real NEAR attestation offline, as at the time of the answer', async () => {
    const r = await replayEvidence(ev());
    expect(st(r, 'intel')).toBe('pass');
    expect(st(r, 'fresh')).toBe('pass');
    expect(r.state).not.toBe('failed');
    // with NVIDIA's recorded signed GPU verdict, the GPU check is redone offline as well
    const g = await replayEvidence(ev({ nras: { response: nras.nras, jwks: nras.jwks } }));
    expect(g.checks.filter((c) => c.status === 'fail')).toEqual([]);
    expect(g.checks.find((c) => /gpu/i.test(c.id))?.status).toBe('pass');
  });
  it('fails when the evidence was changed or does not belong to the nonce', async () => {
    const bad = JSON.parse(JSON.stringify(report));
    const q = bad.model_attestations[0].intel_quote as string;
    bad.model_attestations[0].intel_quote = q.slice(0, 200) + (q[200] === '0' ? '1' : '0') + q.slice(201);
    expect((await replayEvidence(ev({ report: bad }))).state).toBe('failed');
    expect(st(await replayEvidence(ev({ nonce: 'ab'.repeat(32) })), 'fresh')).toBe('fail');
  });
  it('judged today, old collateral no longer passes; fresh collateral can be supplied instead', async () => {
    const today = await replayEvidence(ev(), { at: 'now', nowMs: (col.recordedAt + 400 * 86400) * 1000 });
    expect(st(today, 'intel')).toBe('fail');
    // NVIDIA's short-lived signed verdict is judged as of the answer, not today
    const g = await replayEvidence(ev({ nras: { response: nras.nras, jwks: nras.jwks } }), { at: 'now', nowMs: (col.recordedAt + 2 * 86400) * 1000, fetchCollateral: async (q) => col.collateral[bytesToHex(sha256(q))] });
    expect(st(g, 'intel')).toBe('pass');
    expect(g.checks.find((c) => c.id === 'gpu')?.status).toBe('pass');
    let asked = 0;
    await replayEvidence(ev(), { fetchCollateral: async (q) => { asked++; return col.collateral[Object.keys(col.collateral)[0]]; } });
    expect(asked).toBeGreaterThan(0);
  });
  it('the recorder keeps what the checks used, and mock evidence replays too', async () => {
    const rec = recorder(async () => ({ x: 1 }), { fetch: async () => ({ response: 'r', jwks: { keys: [] } }), verify: async () => ({ ok: true, detail: 'd', by: 'b' }) as any });
    await rec.fetchCollateral(hexToBytes('abcd'));
    await rec.verifyGpu!('p', 'n');
    const c = rec.captured();
    expect(Object.keys(c.collateral)).toHaveLength(1);
    expect(c.nras).toEqual({ response: 'r', jwks: { keys: [] } });
    const nonce = 'cd'.repeat(32);
    const m = makeMockReport(randomBytes(32), randomBytes(32), 'demo/llama-sim', nonce, generateXWingServerKey().config);
    const e: Evidence = { v: 1, kind: 'r0-attestation-evidence', format: 'mock', provider: 'r0-demo', model: 'demo/llama-sim', nonce, capturedAt: new Date().toISOString(), report: m };
    expect(validEvidence(e)).toBe(true);
    expect(validEvidence({ ...e, nonce: 'x' })).toBe(false);
    expect((await replayEvidence(e)).state).toBe('demo');
  });
});
