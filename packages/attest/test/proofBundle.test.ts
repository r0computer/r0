import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { makeBundle, isBundle, checkBundleEvidence, bindCheck } from '../src/proofBundle.ts';
import { replayEvidence, type Evidence } from '../src/evidence.ts';
import type { Receipt, ReceiptCore } from '../src/receipt.ts';

const fx = (n: string) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));
const report = fx('near-qwen3.8-27b-ed25519.json'), col = fx('near-collateral.json');
export const nearEvidence = (): Evidence => ({ v: 1, kind: 'r0-attestation-evidence', format: 'near', provider: 'near-ai', model: 'Qwen/Qwen3.8-27B', nonce: report.model_attestations[0].request_nonce, capturedAt: new Date(col.recordedAt * 1000).toISOString(), report, collateral: col.collateral });

describe('answer proof bundle', () => {
  it('binds a receipt to the evidence it was made from, and catches a mismatch', async () => {
    const e = nearEvidence();
    const id = (await replayEvidence(e)).identity!;
    const core: ReceiptCore = { v: 1, kind: 'r0-answer-receipt', provider: 'near-ai', model: e.model, measurement: id.measurement, quoteHash: id.quoteHash ?? '', e2eeKey: id.e2eeKey!, verifiedAt: e.capturedAt, answeredAt: e.capturedAt, chatId: 'c', contentHash: 'a'.repeat(64), requestHash: 'r', responseHash: 's', demo: false };
    const r = { core, receiptHash: '0x', r0: { signer: '0x', signature: '0x' } } as Receipt;
    const b = makeBundle(r, e);
    expect(isBundle(b)).toBe(true);
    expect(isBundle({ ...b, evidence: { ...e, kind: 'x' } })).toBe(false);
    const ok = await checkBundleEvidence(b);
    expect(ok.bind.status).toBe('pass');
    expect(ok.attestation.state).not.toBe('failed');
    const v = ok.attestation;
    expect(bindCheck({ ...r, core: { ...core, measurement: 'ff'.repeat(32) } }, e, v).detail).toMatch(/measurement differs/);
    expect(bindCheck({ ...r, core: { ...core, e2eeKey: 'ab'.repeat(32) } }, e, v).detail).toMatch(/encryption key differs/);
    expect(bindCheck({ ...r, core: { ...core, model: 'other' } }, e, v).detail).toMatch(/model other vs/);
    expect(bindCheck(r, { ...e, capturedAt: '2026-01-01T00:00:00.000Z' }, v).detail).toMatch(/time differs/);
    expect(bindCheck(r, e, { ...v, identity: undefined }).status).toBe('fail');
  });
  it('fails when the receipt leaves out a quote or key that the evidence has', async () => {
    const e = nearEvidence();
    const v = await replayEvidence(e);
    const id = v.identity!;
    expect(id.quoteHash && id.e2eeKey).toBeTruthy();
    const core: ReceiptCore = { v: 1, kind: 'r0-answer-receipt', provider: 'near-ai', model: e.model, measurement: id.measurement, quoteHash: '', e2eeKey: '', verifiedAt: e.capturedAt, answeredAt: e.capturedAt, chatId: '', contentHash: 'a'.repeat(64), requestHash: '', responseHash: '', demo: false };
    const d = bindCheck({ core, receiptHash: '0x', r0: { signer: '0x', signature: '0x' } } as Receipt, e, v).detail;
    expect(d).toMatch(/quote differs/);
    expect(d).toMatch(/encryption key differs/);
  });
});
