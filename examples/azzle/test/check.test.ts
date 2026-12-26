// AZZLE-verify: the one-command check against the real nano-37 delivery, with Base replaced by a fake chain reader.
// One byte changed in the work, the proof, the receipt, the task or the worker must each give NOT VALID.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { checkDelivery, urlSource, type ChainFacts, type Source } from '../src/check.ts';
import { receiptHashOf } from '../src/proof.ts';

const DIR = path.join(path.dirname(new URL(import.meta.url).pathname), '../deliveries/nano-37');
const file = (n: string) => new Uint8Array(readFileSync(path.join(DIR, n)));
const FILES: Record<string, Uint8Array> = { 'receipt.json': file('receipt.json'), 'work.md': file('work.md'), 'proof.json': file('proof.json') };
const TASK = readFileSync(path.join(DIR, 'task.md'), 'utf8');
const R = JSON.parse(new TextDecoder().decode(FILES['receipt.json']));
const ID = 'v2:nano:37';
const facts = (): ChainFacts => ({ taskId: ID, scope: TASK, contract: '0x9126607F88Bb3F08Ed2448DC935D7f3451F6373f',
  submissions: [{ index: 0, worker: '0x50838BCE3e2D75B1226330B7107105bE9A6aEdb2', workHash: R.receiptHash }] });
const src = (change: Record<string, Uint8Array> = {}): Source => ({ label: 'test', get: async (n) => { const b = { ...FILES, ...change }[n]; if (!b) throw new Error(`${n} missing`); return b; } });
const chain = (f: ChainFacts = facts()) => ({ read: async () => f });
/** one byte of b changed at offset i (a different printable character, so JSON stays readable where it was) */
const flip = (b: Uint8Array, i: number) => { const c = new Uint8Array(b); c[i] = c[i] === 0x61 ? 0x62 : 0x61; return c; };
const at = (b: Uint8Array, s: string) => { const i = Buffer.from(b).indexOf(s); expect(i).toBeGreaterThan(-1); return i; };
const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o, null, 2) + '\n');

describe('AZZLE-verify: one command, workHash and task from Base', () => {
  it('the real delivery is VALID, with the hash chain from Base to the files', async () => {
    const out = await checkDelivery(src(), { taskId: ID, requireMeasuredModel: true }, chain());
    expect(out.valid, out.reason).toBe(true);
    expect(out.reason).toMatch(/workHash on Base is the hash of this receipt, the receipt covers this work and this proof/);
    const c = out.chain.join('\n');
    expect(c).toMatch(/task text +read from Base/);
    expect(c).toMatch(new RegExp(`workHash +${R.receiptHash} on Base`));
    expect(c).toMatch(/receiptHash .* the same as the workHash/);
    expect(c).toMatch(/work\.md .*: the same/);
    expect(c).toMatch(/proof\.json .*: the same/);
  });
  it('one byte changed in the work: NOT VALID', async () => {
    const out = await checkDelivery(src({ 'work.md': flip(FILES['work.md'], 10) }), { taskId: ID }, chain());
    expect(out.valid).toBe(false);
    expect(out.reason).toMatch(/\(artifacts\)$/);
    expect(out.chain.join('\n')).toMatch(/work\.md .*DIFFERENT/);
  });
  it('one byte changed in the proof: NOT VALID', async () => {
    const p = FILES['proof.json'];
    for (const i of [at(p, '"request"') + 20, p.length - 20]) {
      const out = await checkDelivery(src({ 'proof.json': flip(p, i) }), { taskId: ID }, chain());
      expect(out.valid).toBe(false);
      expect(out.reason).toMatch(/\(artifacts\)$/);
    }
  });
  it('one byte changed in the receipt: NOT VALID, also when its receiptHash is made to fit', async () => {
    const r = FILES['receipt.json'];
    const out = await checkDelivery(src({ 'receipt.json': flip(r, at(r, '"completedAt"') + 20) }), { taskId: ID }, chain());
    expect(out.valid).toBe(false);
    expect(out.reason).toMatch(/is not the hash of the receipt/);
    const r2 = { ...R, completedAt: R.completedAt.replace('10:30', '10:31') }; delete r2.receiptHash; r2.receiptHash = receiptHashOf(r2);
    const out2 = await checkDelivery(src({ 'receipt.json': enc(r2) }), { taskId: ID }, chain());
    expect(out2.valid).toBe(false);
    expect(out2.reason).toMatch(/submitted workHash .* is not this receipt/);
  });
  it('one byte changed in the task (onchain text, or a --task file that differs from it): NOT VALID', async () => {
    const f = facts(); f.scope = TASK.replace('100 words', '101 words');
    const out = await checkDelivery(src(), { taskId: ID }, chain(f));
    expect(out.valid).toBe(false);
    expect(out.reason).toMatch(/not the posted task/);
    const out2 = await checkDelivery(src(), { taskId: ID, task: TASK.replace('USDC', 'USDT') }, chain());
    expect(out2).toMatchObject({ valid: false, reason: expect.stringMatching(/task file is not the task text posted on Base/) });
  });
  it('one byte changed in the worker (receipt, or the submission on Base): NOT VALID', async () => {
    const w = R.worker.slice(0, -1) + (R.worker.endsWith('2') ? '3' : '2');
    const r2 = { ...R, worker: w }; delete r2.receiptHash; r2.receiptHash = receiptHashOf(r2);
    const out = await checkDelivery(src({ 'receipt.json': enc(r2) }), { taskId: ID }, chain());
    expect(out).toMatchObject({ valid: false, reason: expect.stringMatching(/has no submission on Base/) });
    const f = facts(); f.submissions[0].worker = w;
    expect((await checkDelivery(src(), { taskId: ID }, chain(f))).valid).toBe(false);
    // the same worker in the receipt and on Base, but not the worker the enclave was asked for
    const f2 = facts(); f2.submissions[0] = { index: 0, worker: w, workHash: r2.receiptHash };
    const out3 = await checkDelivery(src({ 'receipt.json': enc(r2) }), { taskId: ID }, chain(f2));
    expect(out3).toMatchObject({ valid: false, reason: expect.stringMatching(/\(proof\)$/) });
  });
  it('one byte changed in the workHash on Base, or another task id: NOT VALID', async () => {
    const f = facts(); f.submissions[0].workHash = R.receiptHash.slice(0, -1) + (R.receiptHash.endsWith('d') ? 'e' : 'd');
    expect((await checkDelivery(src(), { taskId: ID }, chain(f))).reason).toMatch(/is not this receipt/);
    expect((await checkDelivery(src(), { taskId: 'v2:nano:36' }, chain())).reason).toMatch(/receipt is for task v2:nano:37, not v2:nano:36/);
    expect((await checkDelivery(src(), { taskId: ID, hash: '0x' + '00'.repeat(32) }, chain())).reason).toMatch(/not the workHash submitted on Base/);
  });
  it('task text not onchain: says so and asks for --task; with --task it checks', async () => {
    const f = facts(); f.scope = null;
    const out = await checkDelivery(src(), { taskId: ID }, chain(f));
    expect(out).toMatchObject({ valid: false, needTask: true, reason: expect.stringMatching(/not on Base; pass the task exactly as posted with --task FILE/) });
    expect((await checkDelivery(src(), { taskId: ID, task: TASK }, chain(f))).valid).toBe(true);
  });
  it('Base cannot be read: NOT VALID with the reason, never VALID', async () => {
    const out = await checkDelivery(src(), { taskId: ID }, { read: async () => { throw new Error('the RPC is not Base mainnet'); } });
    expect(out).toMatchObject({ valid: false, reason: expect.stringMatching(/could not read v2:nano:37 from Base: the RPC is not Base mainnet/) });
  });
  it('a GitHub folder link is read from raw.githubusercontent.com; only https', async () => {
    const seen: string[] = [];
    const fake = (async (u: string) => { seen.push(u); const b = FILES[u.split('/').pop()!]; return { ok: !!b, status: b ? 200 : 404, url: u, headers: new Headers(), arrayBuffer: async () => b.slice().buffer }; }) as any;
    const s = urlSource('https://github.com/r0computer/r0/tree/main/examples/azzle/deliveries/nano-37', fake);
    expect((await checkDelivery(s, { taskId: ID }, chain())).valid).toBe(true);
    expect(seen).toEqual(['receipt.json', 'work.md', 'proof.json'].map((n) => `https://raw.githubusercontent.com/r0computer/r0/main/examples/azzle/deliveries/nano-37/${n}`));
    expect(() => urlSource('http://example.com/d')).toThrow(/only https/);
  });
});
