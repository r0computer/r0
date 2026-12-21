import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { makeChatProof, isChatProof, checkChatProof, auditSummary, type AnswerResult } from '../src/chatProof.ts';
import { replayEvidence, type Evidence } from '../src/evidence.ts';
import type { Receipt, ReceiptCore } from '../src/receipt.ts';
import type { Check } from '../src/types.ts';

const fx = (n: string) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));
const report = fx('near-qwen3.8-27b-ed25519.json'), col = fx('near-collateral.json');
const e: Evidence = { v: 1, kind: 'r0-attestation-evidence', format: 'near', provider: 'near-ai', model: 'Qwen/Qwen3.8-27B', nonce: report.model_attestations[0].request_nonce, capturedAt: new Date(col.recordedAt * 1000).toISOString(), report, collateral: col.collateral };
const okReceipt = async (): Promise<Check[]> => [{ id: 'r0sig', label: 'Signed by the r0 receipt key', status: 'pass', by: 't' }];

describe('conversation audit file', () => {
  it('keeps no conversation, stores shared evidence once, and checks every answer', async () => {
    const id = (await replayEvidence(e)).identity!;
    const core = (answeredAt: string): ReceiptCore => ({ v: 1, kind: 'r0-answer-receipt', provider: 'near-ai', model: e.model, measurement: id.measurement, quoteHash: id.quoteHash ?? '', e2eeKey: id.e2eeKey!, verifiedAt: e.capturedAt, answeredAt, chatId: '', contentHash: 'a'.repeat(64), requestHash: 'r', responseHash: 's', demo: false });
    const r = (t: string) => ({ core: core(t), receiptHash: '0x', r0: { signer: '0x', signature: '0x' }, salt: 'ab', content: { messages: [{ role: 'user', content: 'secret words' }], answer: 'x' } }) as Receipt;
    const demo = { core: { ...core('2026-12-19T10:00:00Z'), provider: 'r0-demo', model: 'demo/llama-sim', demo: true }, receiptHash: '0x', r0: { signer: '0x', signature: '0x' } } as Receipt;
    const cp = makeChatProof([{ receipt: r('2026-12-19T10:01:00Z'), evidence: e }, { receipt: r('2026-12-19T10:02:00Z'), evidence: e }, { receipt: demo }]);
    expect(JSON.stringify(cp)).not.toContain('secret words');
    expect(Object.keys(cp.evidence)).toHaveLength(1);
    expect(isChatProof(cp)).toBe(true);
    const res = await checkChatProof(cp, okReceipt);
    expect(res.ok).toBe(true);
    expect(res.answers.map((a) => a.bind?.status ?? 'receipt only')).toEqual(['pass', 'pass', 'receipt only']);
    // one answer glued to evidence it was not made from, another naming evidence that is missing
    const bad = { ...cp, answers: [{ ...cp.answers[0], receipt: { ...cp.answers[0].receipt, core: { ...cp.answers[0].receipt.core, measurement: 'ff'.repeat(32) } } }, { ...cp.answers[1], nonce: 'cd'.repeat(32) }, cp.answers[2]] };
    const br = await checkChatProof(bad, okReceipt);
    expect(br.ok).toBe(false);
    expect(br.answers.map((a) => a.ok)).toEqual([false, false, true]);
    expect(br.answers[1].bind?.detail).toMatch(/missing from the file/);
    // a failed receipt check fails its answer
    expect((await checkChatProof(cp, async () => [{ id: 'hash', label: 'h', status: 'fail', by: 't' }])).ok).toBe(false);
  });
  it('binds each answer only to the evidence stored under its own nonce, and one broken evidence fails only its answers', async () => {
    const cp = makeChatProof([{ receipt: { core: { v: 1, kind: 'r0-answer-receipt', provider: 'evil', model: 'other/model' } as ReceiptCore, receiptHash: '0x', r0: { signer: '0x', signature: '0x' } } as Receipt, evidence: e }]);
    // evidence keyed under a name that is not its nonce (an answer could borrow another evidence's replay)
    expect(isChatProof({ ...cp, evidence: { other: e } })).toBe(false);
    expect(isChatProof({ ...cp, answers: [{ ...cp.answers[0], nonce: 7 }] })).toBe(false);
    const broken: Evidence = { ...e, nonce: 'ef'.repeat(32), format: 'mock', report: {} as any };
    const id = (await replayEvidence(e)).identity!;
    const good: ReceiptCore = { v: 1, kind: 'r0-answer-receipt', provider: 'near-ai', model: e.model, measurement: id.measurement, quoteHash: id.quoteHash ?? '', e2eeKey: id.e2eeKey!, verifiedAt: e.capturedAt, answeredAt: e.capturedAt, chatId: '', contentHash: 'a'.repeat(64), requestHash: '', responseHash: '', demo: false };
    const mk = (core: ReceiptCore) => ({ core, receiptHash: '0x', r0: { signer: '0x', signature: '0x' } }) as Receipt;
    const two = makeChatProof([{ receipt: mk(good), evidence: e }, { receipt: mk({ ...good, model: broken.model }), evidence: broken }]);
    const res = await checkChatProof(two, okReceipt);
    expect(res.answers.map((a) => a.ok)).toEqual([true, false]);
  });
});

describe('audit summary', () => {
  const ans = (ok: boolean, receiptOnly: boolean, warn = false): AnswerResult => ({ index: 0, model: 'm', answeredAt: '', ok, receiptOnly,
    receipt: [{ id: 'hash', label: 'x', status: warn ? 'warn' : ok ? 'pass' : 'fail', by: 'b' }] });
  it('never says "check out" when an answer was checked by receipt only', () => {
    expect(auditSummary([ans(true, false), ans(true, false)])).toBe('All 2 answers check out.');
    expect(auditSummary([ans(true, false)])).toBe('The answer checks out.');
    expect(auditSummary([ans(true, false), ans(true, true)])).toBe('All 2 answers pass. 1 answer was checked by receipt only, because the attestation evidence was not kept.');
    expect(auditSummary([ans(true, true), ans(true, true)])).toBe('All 2 answers pass. All 2 were checked by receipt only, because the attestation evidence was not kept.');
    expect(auditSummary([ans(true, true)])).toBe('The answer passes. It was checked by receipt only, because the attestation evidence was not kept.');
    expect(auditSummary([ans(true, false, true), ans(true, true)])).toBe('All 2 answers pass, 1 with warnings. 1 answer was checked by receipt only, because the attestation evidence was not kept.');
    expect(auditSummary([ans(false, false), ans(true, true), ans(true, true)])).toBe('1 of 3 answers failed a check. 2 answers were checked by receipt only, because the attestation evidence was not kept.');
  });
});
