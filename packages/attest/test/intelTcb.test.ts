import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { sha256 } from '@noble/hashes/sha2.js';
import { advisoryUrl, advisoryLinks, tcbEvaluation, describeIntelTcb, intelFact } from '../src/intelTcb.ts';
import { verifyNearReport } from '../src/near.ts';
import { identityFacts, factChanges, SOFTWARE_FIELDS } from '../src/facts.ts';
import { bytesToHex } from '../src/bytes.ts';

const dir = new URL('./fixtures/', import.meta.url);
const report = JSON.parse(fs.readFileSync(new URL('near-qwen3.8-27b-ed25519.json', dir), 'utf8'));
const col = JSON.parse(fs.readFileSync(new URL('near-collateral.json', dir), 'utf8'));

describe("Intel's verdict", () => {
  it('links only real advisory ids, to Intel', () => {
    expect(advisoryUrl('INTEL-SA-01436')).toBe('https://www.intel.com/content/www/us/en/security-center/advisory/intel-sa-01436.html');
    for (const bad of ['INTEL-SA-1436', 'INTEL-SA-01436/../x', 'javascript:alert(1)', 'intel-sa-01436', ' INTEL-SA-01436']) expect(advisoryUrl(bad)).toBeUndefined();
    expect(advisoryLinks(['INTEL-SA-01397', 'nope', 'INTEL-SA-01397'])).toEqual([{ text: 'INTEL-SA-01397', href: advisoryUrl('INTEL-SA-01397') }]);
  });

  it('reads the evaluation number from the TCB info (not its signing date), and nothing from junk', () => {
    expect(tcbEvaluation({ tcb_info: JSON.stringify({ tcbEvaluationDataNumber: 20, issueDate: '2026-12-18T00:04:26Z' }) })).toEqual({ evaluation: 20 });
    expect(tcbEvaluation({ tcb_info: '{bad' })).toEqual({});
    expect(tcbEvaluation({ tcb_info: JSON.stringify({ tcbEvaluationDataNumber: '20' }) })).toEqual({});
    expect(tcbEvaluation(undefined)).toEqual({});
  });

  it('describes and compares', () => {
    const t = { status: 'OutOfDate', advisories: ['INTEL-SA-01436', 'INTEL-SA-01397'], evaluation: 20 };
    expect(describeIntelTcb(t)).toBe('TCB status OutOfDate; Intel TCB evaluation 20; advisories INTEL-SA-01436, INTEL-SA-01397');
    expect(describeIntelTcb({ status: 'UpToDate', advisories: [] })).toBe('TCB status UpToDate; no Intel advisories apply');
    expect(intelFact(t)).toBe('OutOfDate, evaluation 20, advisories INTEL-SA-01397 INTEL-SA-01436');
    expect(intelFact({ status: 'UpToDate', advisories: [], evaluation: 21 })).toBe('UpToDate, evaluation 21, advisories none');
    expect(SOFTWARE_FIELDS).not.toContain('intel');
  });

  it("a real NEAR report: the Intel check names the evaluation, identity and change feed carry the verdict", async () => {
    const fetchCollateral = async (q: Uint8Array) => col.collateral[bytesToHex(sha256(q))];
    const r = await verifyNearReport(report, { nonce: report.model_attestations[0].request_nonce, model: 'Qwen/Qwen3.8-27B', fetchCollateral, now: col.recordedAt });
    const intel = r.checks.find((c) => c.id === 'intel')!;
    expect(intel.detail).toMatch(/^TCB status UpToDate; Intel TCB evaluation 20; (no Intel advisories apply|advisories INTEL-SA-\d{5}(, INTEL-SA-\d{5})*); TDX module/);
    expect(r.identity?.intelTcb).toEqual({ status: 'UpToDate', evaluation: 20, advisories: expect.any(Array) });
    for (const l of intel.links ?? []) expect(l.href).toBe(advisoryUrl(l.text));
    const f = identityFacts(r);
    expect(f.intel).toMatch(/^UpToDate, evaluation 20, advisories /);
    // A new Intel update round shows up as a change, like a software change.
    expect(factChanges(f, { ...f, intel: f.intel!.replace('evaluation 20', 'evaluation 21') })).toEqual([{ what: 'intel', from: f.intel, to: f.intel!.replace('evaluation 20', 'evaluation 21') }]);
  });
});
