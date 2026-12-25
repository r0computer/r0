// AZZLE-gpu (reported by Azzle): missing or broken NVIDIA evidence used to give only a warning and the delivery was
// still VALID. Each case is a dishonest worker who changes the proof and makes every hash consistent again.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { verifyDelivery, hardwareProblems, r0EnclaveVerifier, type AzzleReceipt, type Step } from '../src/verify.ts';
import { mustPassOwnVerifier } from '../src/worker.ts';
import { receiptHashOf, sha256Hex0x, enc, type EnclaveProof } from '../src/proof.ts';

const DIR = path.join(path.dirname(new URL(import.meta.url).pathname), '../sample');
const TASK = readFileSync(path.join(DIR, 'task.md'), 'utf8');
const R0: AzzleReceipt = JSON.parse(readFileSync(path.join(DIR, 'delivery/receipt.json'), 'utf8'));
const WORK = readFileSync(path.join(DIR, 'delivery/work.md'), 'utf8');
const P0: EnclaveProof = JSON.parse(readFileSync(path.join(DIR, 'delivery/proof.json'), 'utf8'));
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

function forge(change: (p: any) => void) {
  const p: any = clone(P0); change(p);
  const proof = enc.encode(JSON.stringify(p, null, 1)), work = enc.encode(WORK);
  const r: any = { ...clone(R0) }; delete r.receiptHash;
  r.artifacts = [{ type: 'file', uri: 'work.md', hash: sha256Hex0x(work), mimeType: 'text/markdown' }, { type: 'file', uri: 'proof.json', hash: sha256Hex0x(proof), mimeType: 'application/json' }];
  r.receiptHash = receiptHashOf(r);
  return { d: { receipt: r as AzzleReceipt, work, proof }, p, r };
}
const why = async (change: (p: any) => void) => {
  const { d } = forge(change);
  const res = await verifyDelivery(d, { task: TASK });
  const bad = res.steps.find((s: Step) => !s.ok);
  return { valid: res.valid, id: bad?.id, detail: bad?.detail ?? '' };
};
const payload = (p: any, f: (pl: any) => void) => { const ma = p.evidence.report.model_attestations[0]; const pl = JSON.parse(ma.nvidia_payload); f(pl); ma.nvidia_payload = JSON.stringify(pl); };

describe('AZZLE-gpu: the GPU check must pass, not only "not fail"', () => {
  it('the recorded sample stays VALID, with cpu and gpu as passed steps', async () => {
    const res = await verifyDelivery({ receipt: R0, work: enc.encode(WORK), proof: new Uint8Array(readFileSync(path.join(DIR, 'delivery/proof.json'))) }, { task: TASK, hash: R0.receiptHash, requireMeasuredModel: true });
    expect(res.valid).toBe(true);
    expect(res.steps.find((s) => s.id === 'cpu')).toMatchObject({ ok: true, detail: 'Intel TDX check passed' });
    expect(res.steps.find((s) => s.id === 'gpu')).toMatchObject({ ok: true });
    expect(res.steps.find((s) => s.id === 'gpu')!.detail).toMatch(/^NVIDIA GPU check passed: 7 GPUs \(7 distinct devices\)/);
  });
  it("Azzle's case: evidence.nras deleted (hashes redone) is NOT VALID", async () => {
    expect(await why((p) => { delete p.evidence.nras; })).toEqual({ valid: false, id: 'gpu', detail: 'the proof holds no NVIDIA attestation result (evidence.nras), so the GPUs are not proven' });
  });
  it('unreadable NVIDIA result: NOT VALID', async () => {
    for (const bad of [[['JWT', 'not.a.token'], {}], [['JWT', (P0.evidence.nras!.response as any)[0][1].replace(/\.[^.]+$/, '.AAAA')], (P0.evidence.nras!.response as any)[1]]]) {
      const r = await why((p) => { p.evidence.nras.response = bad; });
      expect(r.valid).toBe(false);
      expect(r.id).toBe('gpu');
      expect(r.detail).toMatch(/^NVIDIA's attestation result in the proof does not check out: /);
    }
    const noKeys = await why((p) => { p.evidence.nras.jwks = { keys: [] }; });
    expect(noKeys).toMatchObject({ valid: false, id: 'gpu' });
  });
  it('expired NVIDIA result (evidence claimed two hours later than NVIDIA signed it): NOT VALID', async () => {
    const exp = JSON.parse(Buffer.from((P0.evidence.nras!.response as any)[0][1].split('.')[1], 'base64url').toString()).exp;
    const r = await why((p) => { p.evidence.capturedAt = new Date((exp + 3600) * 1000).toISOString(); });
    expect(r).toMatchObject({ valid: false, id: 'gpu' });
    expect(r.detail).toMatch(/does not check out: .*expired/);
  });
  it('GPU evidence for another nonce, or none: NOT VALID with one reason', async () => {
    const other = await why((p) => payload(p, (pl) => { pl.nonce = 'ab'.repeat(32); }));
    expect(other).toMatchObject({ valid: false, id: 'attestation' });
    expect(other.detail).toMatch(/GPU evidence was produced for our nonce/);
    const none = await why((p) => { delete p.evidence.report.model_attestations[0].nvidia_payload; });
    expect(none).toMatchObject({ valid: false, id: 'attestation' });
    expect(none.detail).toMatch(/no nvidia_payload/);
  });
  it('zero GPUs listed, or fewer than NVIDIA attested: NOT VALID', async () => {
    expect(await why((p) => payload(p, (pl) => { pl.evidence_list = []; }))).toEqual({ valid: false, id: 'gpu', detail: 'the report lists no GPUs' });
    expect(await why((p) => payload(p, (pl) => { pl.evidence_list.pop(); }))).toEqual({ valid: false, id: 'gpu', detail: "the report lists 6 GPUs, but NVIDIA's result covers 7" });
  });
  it('any warning on gpu or gpu-nonce, and a CPU that is not up to date: NOT VALID (rules on synthetic checks)', () => {
    const e: any = clone(P0.evidence);
    const pass = (id: string, detail = 'ok'): any => ({ id, label: id, status: 'pass' as const, detail, by: 'test' });
    const base: any[] = [pass('intel', 'TCB status UpToDate'), pass('gpu-nonce', '7 x HOPPER'), pass('gpu', '7 GPUs')];
    const withCheck = (c: any): any => ({ checks: base.map((x) => (x.id === c.id ? c : x)) });
    expect(hardwareProblems({ checks: base } as any, e)).toEqual({});
    expect(hardwareProblems(withCheck({ id: 'gpu', label: 'gpu', status: 'warn', detail: 'NVIDIA flagged a certificate on hold for GPU-0; 7 GPUs' }), e).gpu)
      .toBe("NVIDIA's result carries a warning (NVIDIA flagged a certificate on hold for GPU-0; 7 GPUs); a GPU warning makes the delivery not valid");
    expect(hardwareProblems(withCheck({ id: 'gpu', label: 'gpu', status: 'warn', detail: "GPU driver without NVIDIA's fix for GPU-0 (595.10); 7 GPUs" }), e).gpu).toMatch(/a GPU warning makes the delivery not valid$/);
    expect(hardwareProblems(withCheck({ id: 'gpu', label: 'gpu', status: 'warn', detail: 'GPU evidence not checked in this build' }), e).gpu).toMatch(/a GPU warning/);
    expect(hardwareProblems(withCheck({ id: 'gpu-nonce', label: 'n', status: 'warn', detail: '7 x HOPPER' }), e).gpu).toBe("the GPU evidence was not made for this request's nonce");
    expect(hardwareProblems(<any>{ checks: base.filter((c) => c.id !== 'gpu') }, e).gpu).toBe('the GPU check did not run');
    expect(hardwareProblems(<any>{ checks: base.filter((c) => c.id !== 'gpu' && c.id !== 'gpu-nonce') }, e).gpu).toBe('the report holds no NVIDIA GPU evidence');
    expect(hardwareProblems(withCheck({ id: 'intel', label: 'i', status: 'warn', detail: 'TCB status OutOfDate; advisories INTEL-SA-00837' }), e).cpu)
      .toBe('Intel reports this machine is not up to date (TCB status OutOfDate; advisories INTEL-SA-00837); a CPU warning makes the delivery not valid');
    expect(hardwareProblems(<any>{ checks: base.filter((c) => c.id !== 'intel') }, e).cpu).toBe('the evidence has no Intel or AMD hardware check');
    expect(hardwareProblems({ checks: [...base.filter((c) => c.id !== 'intel'), { id: 'amd', label: 'a', status: 'pass', detail: 'ok', by: 'test' }] } as any, e)).toEqual({});
  });
  it("Azzle's VerifierAdapter: not valid, confidence 0, the reason in notes", async () => {
    const { d } = forge((p) => { delete p.evidence.nras; });
    const v = await r0EnclaveVerifier.evaluate(d.receipt, { task: TASK, files: { work: d.work, proof: d.proof } });
    expect(v).toMatchObject({ valid: false, confidence: 0, notes: 'gpu: the proof holds no NVIDIA attestation result (evidence.nras), so the GPUs are not proven' });
  });
  it('the worker never hands in what its own verifier refuses (the paid answer rides on the error)', async () => {
    await expect(mustPassOwnVerifier({ receipt: R0, work: WORK, proof: P0 }, TASK)).resolves.toBeUndefined();
    const p: any = clone(P0); delete p.evidence.nras;
    const err: any = await mustPassOwnVerifier({ receipt: R0, work: WORK, proof: p }, TASK).catch((e) => e);
    expect(err.message).toMatch(/^not handed in: this delivery does not pass its own verifier \(/);
    expect(err.delivery.work).toBe(WORK);
    // with its receipt redone, the reason is the GPU rule itself
    const { r } = forge((q) => { delete q.evidence.nras; });
    const err2: any = await mustPassOwnVerifier({ receipt: r, work: WORK, proof: p }, TASK).catch((e) => e);
    expect(err2.message).toBe('not handed in: this delivery does not pass its own verifier (gpu: the proof holds no NVIDIA attestation result (evidence.nras), so the GPUs are not proven)');
  });
});
