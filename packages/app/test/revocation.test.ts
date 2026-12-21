import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { sha256 } from '@noble/hashes/sha2.js';
import { recheckOne } from '../src/lib/revocation.ts';
import { messageRows } from '../src/lib/messagePanel.ts';
import { replayEvidence, type Evidence } from '../../attest/src/evidence.ts';
import { bytesToHex } from '../../attest/src/bytes.ts';

const fx = (n: string) => JSON.parse(fs.readFileSync(new URL(`../../attest/test/fixtures/${n}`, import.meta.url), 'utf8'));
const report = fx('near-qwen3.8-27b-ed25519.json'), col = fx('near-collateral.json'), nras = fx('nras-qwen.json');
const ev: Evidence = { v: 1, kind: 'r0-attestation-evidence', format: 'near', provider: 'near-ai', model: 'Qwen/Qwen3.8-27B', nonce: report.model_attestations[0].request_nonce,
  capturedAt: new Date(col.recordedAt * 1000).toISOString(), report, collateral: col.collateral, nras: { response: nras.nras, jwks: nras.jwks } };
const fresh = async (q: Uint8Array) => col.collateral[bytesToHex(sha256(q))];
const soon = (col.recordedAt + 2 * 86400) * 1000;

describe('revocation watch', () => {
  it('a past check that still passes today with fresh collateral is ok', async () => {
    expect((await recheckOne(ev, fresh, [], soon)).state).toBe('ok');
  });
  it('flags it when the inference build is blocked later, or Intel no longer accepts the platform', async () => {
    const eng = (await replayEvidence(ev)).identity!.engines!.find((e) => e.commit)!;
    const r = await recheckOne(ev, fresh, [{ commit: eng.commit, reason: 'remote code execution (test)', since: '2026-12-20' }], soon);
    expect(r.state).toBe('revoked');
    expect(r.reason).toMatch(/remote code execution \(test\)/);
    const late = await recheckOne(ev, fresh, [], (col.recordedAt + 400 * 86400) * 1000);
    expect(late.state).toBe('revoked');
    expect(late.reason).toMatch(/Intel/);
  });
  it('never flags when fresh data is unavailable or the format is not re-checkable', async () => {
    expect((await recheckOne(ev, async () => { throw new Error('offline'); }, [], soon))).toMatchObject({ state: 'unchecked', reason: expect.stringMatching(/offline/) });
    expect((await recheckOne({ ...ev, format: 'mock' }, fresh, [], soon)).state).toBe('unchecked');
  });
  it('the answer panel says what the later check found', () => {
    const m: any = { role: 'assistant', content: 'x', at: '', verify: { state: 'verified', summary: '', verifiedAt: '', provider: 'near-ai', checks: [] } };
    const row = (later: any) => messageRows(m, undefined, undefined, later).find((r) => r.id === 'later');
    expect(row(undefined)).toBeUndefined();
    expect(row({ state: 'revoked', at: '2026-12-21T00:00:00Z', reason: 'r' })).toMatchObject({ status: 'fail', sentence: expect.stringMatching(/2026-12-21.*no longer passes.*possibly exposed/) });
    expect(row({ state: 'ok', at: '2026-12-21T00:00:00Z' })?.status).toBe('pass');
    expect(row({ state: 'unchecked', at: '2026-12-21T00:00:00Z', reason: 'simulated enclave' })?.sentence).toBe('Not checked again: simulated enclave.');
  });
});
