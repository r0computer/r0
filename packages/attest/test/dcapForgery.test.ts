// Item 101: r0's Intel quote check must refuse forged Intel collateral. CVE-2026-22696 (dcap-qvl before 0.3.9) was a
// verifier that did not check the QE identity; these tests fail if the dependency, or r0's use of it, ever stops
// checking the QE identity, the TCB info or their signatures.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { sha256 } from '@noble/hashes/sha2.js';
import { verifyNearReport } from '../src/near.ts';
import { bytesToHex } from '../src/bytes.ts';

const dir = new URL('./fixtures/', import.meta.url);
const report = JSON.parse(fs.readFileSync(new URL('near-qwen3.8-27b-ed25519.json', dir), 'utf8'));
const col = JSON.parse(fs.readFileSync(new URL('near-collateral.json', dir), 'utf8'));
const NONCE = report.model_attestations[0].request_nonce as string;
const MODEL = 'Qwen/Qwen3.8-27B';

const run = (change: (c: any) => void, now = col.recordedAt) => verifyNearReport(report, {
  nonce: NONCE, model: MODEL, now,
  fetchCollateral: async (q: Uint8Array) => { const c = structuredClone(col.collateral[bytesToHex(sha256(q))]); change(c); return c; },
});
const intel = (r: any) => r.checks.find((c: any) => c.id === 'intel');
const flip = (sig: number[]) => { const s = [...sig]; s[5] ^= 1; return s; };

describe('forged Intel collateral is refused (item 101)', () => {
  it('the recorded collateral passes as it is', async () => {
    const r = await run(() => {});
    expect(intel(r).status).toBe('pass');
  });
  const cases: [string, (c: any) => void][] = [
    ['QE identity changed, signature kept', (c) => { const q = JSON.parse(c.qe_identity); q.isvprodid = (q.isvprodid ?? 0) + 1; c.qe_identity = JSON.stringify(q); }],
    ['QE identity MRSIGNER changed, signature kept', (c) => { const q = JSON.parse(c.qe_identity); q.mrsigner = 'AB'.repeat(32); c.qe_identity = JSON.stringify(q); }],
    ['QE identity signature broken', (c) => { c.qe_identity_signature = flip(c.qe_identity_signature); }],
    ['QE identity signature missing', (c) => { c.qe_identity_signature = []; }],
    ['TCB info changed (every level up to date), signature kept', (c) => { const t = JSON.parse(c.tcb_info); for (const l of t.tcbLevels ?? []) l.tcbStatus = 'UpToDate'; t.tcbLevels[0].tcbStatus = 'UpToDate'; t.issueDate = '2026-12-19T00:00:00Z'; c.tcb_info = JSON.stringify(t); }],
    ['TCB info signature broken', (c) => { c.tcb_info_signature = flip(c.tcb_info_signature); }],
    ['TCB info for another platform (FMSPC changed), signature kept', (c) => { const t = JSON.parse(c.tcb_info); t.fmspc = '00'.repeat(6); c.tcb_info = JSON.stringify(t); }],
  ];
  for (const [name, change] of cases) {
    it(name, async () => {
      const r = await run(change);
      expect(intel(r)?.status).toBe('fail'); // the Intel check itself must run and fail, not be missing
      expect(intel(r).detail).toBeTruthy();
      expect(intel(r).detail).not.toMatch(/verification time/i);
      expect(r.state).toBe('failed');
    });
  }
  it('collateral past its next update is refused', async () => {
    // review 105a: `now` is in seconds; a date string failed for an unrelated reason ("Invalid verification time")
    const r = await run(() => {}, 1811808000); // 2027-06-01
    expect(intel(r)?.status).toBe('fail');
    expect(intel(r).detail).toMatch(/expired/i);
  });
});
