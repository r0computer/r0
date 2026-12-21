import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { sha256 } from '@noble/hashes/sha2.js';
import { earFromVerification, signEar, verifyEar, earPublicKey, EAR_PROFILE } from '../src/ear.ts';
import { verifyNearReport } from '../src/near.ts';
import { bytesToHex, randomBytes } from '../src/bytes.ts';
import type { VerificationResult } from '../src/types.ts';

const dir = new URL('./fixtures/', import.meta.url);
const report = JSON.parse(fs.readFileSync(new URL('near-qwen3.8-27b-ed25519.json', dir), 'utf8'));
const col = JSON.parse(fs.readFileSync(new URL('near-collateral.json', dir), 'utf8'));
const NONCE = report.model_attestations[0].request_nonce as string;
const near = () => verifyNearReport(report, { nonce: NONCE, model: 'Qwen/Qwen3.8-27B', now: col.recordedAt, fetchCollateral: async (q) => col.collateral[bytesToHex(sha256(q))], verifyGpu: async () => ({ ok: true, detail: 'ok', by: 'test' }) });
const sk = bytesToHex(randomBytes(32));

describe('attestation results as EAR (draft-ietf-rats-ear-04)', () => {
  it('maps a real NEAR verification to an affirming appraisal with an AR4SI vector and the nonce', async () => {
    const v = await near();
    const c = earFromVerification(v, { build: 'test', iat: 1_800_000_000, ttlS: 3600 });
    expect(c.eat_profile).toBe(EAR_PROFILE);
    expect(c.exp).toBe(1_800_003_600);
    const sm = c.submods['near-ai/Qwen/Qwen3.8-27B'];
    expect(sm.ear_status).toBe(v.state === 'verified' ? 'affirming' : 'warning');
    expect(sm.ear_trustworthiness_vector.hardware).toBe(2);
    expect(sm.ear_trustworthiness_vector['instance-identity']).toBe(2);
    expect(sm.ear_trustworthiness_vector.configuration).toBe(2);
    expect(Buffer.from(sm.eat_nonce!, 'base64url').toString('hex')).toBe(NONCE);
    expect(sm.ear_verifier_claims.measurement).toBe(v.identity!.measurement);
    expect(c.ear_status).toBe(sm.ear_status);
  });
  it('a failed check makes it contraindicated; demo is never better than warning', () => {
    const base: VerificationResult = { state: 'verified', provider: 'p', model: 'm', nonce: 'ab'.repeat(32), verifiedAt: '', summary: '', checks: [{ id: 'intel', label: '', status: 'pass', by: '' }, { id: 'compose', label: '', status: 'pass', by: '' }] };
    expect(earFromVerification(base, { build: 't' }).ear_status).toBe('affirming');
    const bad = earFromVerification({ ...base, state: 'failed', checks: [...base.checks, { id: 'code', label: '', status: 'fail', by: '' }] }, { build: 't' });
    expect(bad.ear_status).toBe('contraindicated');
    expect(bad.submods['p/m'].ear_trustworthiness_vector.executables).toBe(96);
    expect(earFromVerification({ ...base, state: 'demo' }, { build: 't' }).ear_status).toBe('warning');
    const warn = earFromVerification({ ...base, state: 'degraded', checks: [...base.checks, { id: 'gpu', label: '', status: 'warn', by: '' }] }, { build: 't' });
    expect(warn.submods['p/m'].ear_trustworthiness_vector.hardware).toBe(32);
  });
  it('signs as an EdDSA JWT that verifies only with the right key, unchanged and unexpired', async () => {
    const c = earFromVerification(await near(), { build: 'test', iat: 1_800_000_000, ttlS: 3600 });
    const jwt = signEar(c, sk);
    const [h] = jwt.split('.');
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toMatchObject({ alg: 'EdDSA', typ: 'JWT' });
    expect(verifyEar(jwt, earPublicKey(sk), 1_800_000_100)).toEqual(c);
    expect(() => verifyEar(jwt, earPublicKey(bytesToHex(randomBytes(32))), 1_800_000_100)).toThrow(/signature/);
    expect(() => verifyEar(jwt, earPublicKey(sk), 1_800_003_600)).toThrow(/expired/);
    const parts = jwt.split('.');
    const forged = Buffer.from(JSON.stringify({ ...c, ear_status: 'affirming', submods: {} })).toString('base64url');
    expect(() => verifyEar(`${parts[0]}.${forged}.${parts[2]}`, earPublicKey(sk), 1_800_000_100)).toThrow(/signature/);
  });
});

describe('TDX + confidential GPU submods (item 74, draft-kykdxy-rats-tdx-cgpu-ear-profile-02)', () => {
  it('a real NEAR verification gets a "tdx" submod with TDX claims and one "gpu_N" per GPU, all bound to the nonce', async () => {
    const v = await near();
    const c = earFromVerification(v, { build: 'test', iat: 1_800_000_000 });
    const t = c.submods.tdx;
    expect(t).toBeTruthy();
    expect(t.ear_evidence_claims!.tdx_mrtd).toBe(v.identity!.mrTd);
    expect(t.ear_evidence_claims!.tdx_rtmr0).toBe(v.identity!.rtmr[0]);
    expect(t.ear_evidence_claims!.tdx_rtmr3).toBe(v.identity!.rtmr[3]);
    if (v.identity!.tdxModule) expect(t.ear_evidence_claims!.tdx_mrseam).toBe(v.identity!.tdxModule.mrSeam);
    if (v.identity!.intelTcb) {
      expect(t.ear_verifier_claims.attester_tcb_status).toBe(v.identity!.intelTcb.status);
      expect(t.ear_verifier_claims.attester_advisory_ids).toEqual(v.identity!.intelTcb.advisories);
    }
    expect(Object.keys(t.ear_trustworthiness_vector).sort()).toEqual(expect.arrayContaining(['hardware', 'instance-identity']));
    const gpus = Object.keys(c.submods).filter((k) => /^gpu_\d+$/.test(k));
    expect(gpus.length).toBe(v.identity!.gpuCount ?? 0);
    for (const k of [...gpus, 'tdx']) expect(Buffer.from(c.submods[k].eat_nonce!, 'base64url').toString('hex')).toBe(NONCE);
    // the existing per-enclave submod stays first (what `r0 ear` prints)
    expect(Object.keys(c.submods)[0]).toBe('near-ai/Qwen/Qwen3.8-27B');
    const back = verifyEar(signEar(c, sk), earPublicKey(sk), 1_800_000_000);
    expect(back.submods.tdx.ear_evidence_claims!.tdx_mrtd).toBe(v.identity!.mrTd);
  });
  it('a failed GPU check makes every part contraindicated (74a), but only the GPU vectors show the failure; non-TDX gets no such submods', async () => {
    const v = await near();
    const bad: VerificationResult = { ...v, state: 'failed', checks: v.checks.map((c) => (c.id === 'gpu' ? { ...c, status: 'fail' } : c)) };
    const c = earFromVerification(bad, { build: 't' });
    expect(c.ear_status).toBe('contraindicated');
    const g0 = Object.keys(c.submods).find((k) => k.startsWith('gpu_'));
    if (g0) expect(c.submods[g0].ear_status).toBe('contraindicated');
    expect(c.submods.tdx.ear_status).toBe('contraindicated');
    expect(Object.values(c.submods.tdx.ear_trustworthiness_vector)).not.toContain(96);
    const plain = earFromVerification({ ...v, identity: { ...v.identity!, teeType: 'AMD SEV-SNP' } }, { build: 't' });
    expect(plain.submods.tdx).toBeUndefined();
  });
});

describe('part submods never better than a failed whole (item 74a)', () => {
  it('a debug TD or a blocked engine is contraindicated in "tdx", and every gpu_N of a failed appraisal is too', async () => {
    const v = await near();
    const flip = (id: string) => v.checks.map((c) => (c.id === id ? { ...c, status: 'fail' as const } : c));
    for (const id of ['debug', 'engine']) {
      if (!v.checks.some((c) => c.id === id)) continue;
      const c = earFromVerification({ ...v, state: 'failed', checks: flip(id) }, { build: 't' });
      expect(c.ear_status).toBe('contraindicated');
      expect(c.submods.tdx.ear_status).toBe('contraindicated');
      for (const [k, s] of Object.entries(c.submods)) if (k.startsWith('gpu_')) expect(s.ear_status).toBe('contraindicated');
    }
    // A check outside both maps (the relay key) failing still taints the parts.
    const c = earFromVerification({ ...v, state: 'failed', checks: [...v.checks, { id: 'ohttp-key', label: '', status: 'fail', by: '' }] }, { build: 't' });
    expect(c.submods.tdx.ear_status).toBe('contraindicated');
  });
  it('the debug and engine checks are in the tdx trustworthiness vector', async () => {
    const v = await near();
    const c = earFromVerification({ ...v, state: 'degraded', checks: v.checks.map((x) => (x.id === 'debug' ? { ...x, status: 'warn' as const } : x)) }, { build: 't' });
    expect(c.submods.tdx.ear_trustworthiness_vector.configuration).toBe(32);
  });
});
