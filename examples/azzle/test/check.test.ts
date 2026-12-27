// AZZLE-verify: the one-command check against the real nano-37 delivery, with Base replaced by a fake chain reader.
// One byte changed in the work, the proof, the receipt, the task or the worker must each give NOT VALID.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { checkDelivery, urlSource, type ChainFacts, type Source } from '../src/check.ts';
import { CouldNotCheck, NotOnBase } from '../src/errors.ts';
import { readSubmissionsAny, rpcList, PUBLIC_RPCS } from '../src/nano.ts';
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
  it('Base cannot be read: COULD NOT CHECK with the reason, never VALID or NOT VALID', async () => {
    for (const err of [new CouldNotCheck('Base could not be read (mainnet.base.org: fetch failed; base-rpc.publicnode.com: fetch failed)'), new Error('socket hang up')]) {
      const out = await checkDelivery(src(), { taskId: ID }, { read: async () => { throw err; } });
      expect(out).toMatchObject({ valid: false, couldNotCheck: true, reason: expect.stringMatching(/Base could not be read/) });
    }
  });
  it('Base answers that the task does not exist: NOT VALID, not COULD NOT CHECK', async () => {
    const out = await checkDelivery(src(), { taskId: ID }, { read: async () => { throw new NotOnBase('v2:nano:37 does not exist on Base (12 tasks)'); } });
    expect(out.valid).toBe(false);
    expect(out.couldNotCheck).toBeUndefined();
    expect(out.reason).toMatch(/does not exist on Base/);
  });
  it('a second public RPC is tried when the first fails; every RPC down is COULD NOT CHECK naming each', async () => {
    expect(rpcList()).toEqual(PUBLIC_RPCS);
    expect(PUBLIC_RPCS.length).toBeGreaterThanOrEqual(2);
    expect(rpcList('https://my.node/x')).toEqual(['https://my.node/x', ...PUBLIC_RPCS]);
    const m = { taskRegistry: '0x' + '11'.repeat(20), taskScopeRegistry: '0x' + '22'.repeat(20), modes: { bounty: '0x9126607F88Bb3F08Ed2448DC935D7f3451F6373f' } };
    const W = '0x50838BCE3e2D75B1226330B7107105bE9A6aEdb2';
    const good = { getChainId: async () => 8453, readContract: async ({ functionName }: any) => ({ taskCount: 40n, taskMode: m.modes.bounty, submissionCount: 1n, submission: { worker: W, workHash: R.receiptHash }, scopeOf: TASK } as any)[functionName] };
    const down = { getChainId: async () => { throw new Error('HTTP request failed. Status: 503'); } };
    const wrong = { getChainId: async () => 1 };
    const used: string[] = [];
    const f = await readSubmissionsAny(['https://a.example', 'https://b.example', 'https://c.example'], m, ID, (u) => { used.push(u); return (u.includes('c.') ? good : u.includes('b.') ? wrong : down) as any; });
    expect(used).toEqual(['https://a.example', 'https://b.example', 'https://c.example']);
    expect(f.submissions[0]).toMatchObject({ worker: W, workHash: R.receiptHash });
    expect((await checkDelivery(src(), { taskId: ID, requireMeasuredModel: true }, { read: async () => f })).valid).toBe(true);
    const all = readSubmissionsAny(['https://a.example', 'https://b.example'], m, ID, () => down as any);
    await expect(all).rejects.toBeInstanceOf(CouldNotCheck);
    await expect(all).rejects.toThrow(/a\.example: HTTP request failed.*b\.example: HTTP request failed/);
    // an answer that fails the check stops at once, no other RPC asked
    const few = { ...good, readContract: async ({ functionName }: any) => functionName === 'taskCount' ? 12n : good.readContract({ functionName }) };
    const used2: string[] = [];
    await expect(readSubmissionsAny(['https://a.example', 'https://b.example'], m, ID, (u) => { used2.push(u); return few as any; })).rejects.toBeInstanceOf(NotOnBase);
    expect(used2).toEqual(['https://a.example']);
  });
  it('an RPC that fails is named before the next one is asked, so a user who gave --rpc knows a public RPC was used', async () => {
    const m = { taskRegistry: '0x' + '11'.repeat(20), taskScopeRegistry: '0x' + '22'.repeat(20), modes: { bounty: '0x9126607F88Bb3F08Ed2448DC935D7f3451F6373f' } };
    const W = '0x50838BCE3e2D75B1226330B7107105bE9A6aEdb2';
    const good = { getChainId: async () => 8453, readContract: async ({ functionName }: any) => ({ taskCount: 40n, taskMode: m.modes.bounty, submissionCount: 1n, submission: { worker: W, workHash: R.receiptHash }, scopeOf: TASK } as any)[functionName] };
    const down = { getChainId: async () => { throw new Error('HTTP request failed. Status: 503'); } };
    const said: string[] = [];
    await readSubmissionsAny(['https://my.node/x', 'https://b.example'], m, ID, (u) => (u.includes('my.node') ? down : good) as any, (s) => said.push(s));
    expect(said).toEqual(['my.node could not be read (HTTP request failed. Status: 503); asking b.example instead']);
    const quiet: string[] = [];
    await readSubmissionsAny(['https://b.example', 'https://c.example'], m, ID, () => good as any, (s) => quiet.push(s));
    expect(quiet).toEqual([]);
  });
  it('a link that cannot be downloaded is COULD NOT CHECK (tried twice); a 404 is NOT VALID', async () => {
    const L = 'https://github.com/r0computer/r0/tree/main/examples/azzle/deliveries/nano-37';
    const ok = (u: string) => { const b = FILES[u.split('/').pop()!]; return { ok: !!b, status: b ? 200 : 404, url: u, headers: new Headers(), arrayBuffer: async () => b.slice().buffer }; };
    let n = 0;
    const offline = (async () => { n++; throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); }) as any;
    const out = await checkDelivery(urlSource(L, offline), { taskId: ID }, chain());
    expect(out).toMatchObject({ valid: false, couldNotCheck: true, reason: expect.stringMatching(/receipt\.json could not be downloaded .*ENOTFOUND/) });
    expect(n).toBe(2);
    const busy = (async (u: string) => u.endsWith('proof.json') ? { ok: false, status: 503, url: u, headers: new Headers() } : ok(u)) as any;
    expect(await checkDelivery(urlSource(L, busy), { taskId: ID }, chain())).toMatchObject({ couldNotCheck: true, reason: expect.stringMatching(/proof\.json could not be downloaded \(503/) });
    let once = true;
    const blip = (async (u: string) => { if (u.endsWith('work.md') && once) { once = false; return { ok: false, status: 502, url: u, headers: new Headers() }; } return ok(u); }) as any;
    expect((await checkDelivery(urlSource(L, blip), { taskId: ID }, chain())).valid).toBe(true);
    const gone = (async (u: string) => u.endsWith('work.md') ? { ok: false, status: 404, url: u, headers: new Headers() } : ok(u)) as any;
    const out4 = await checkDelivery(urlSource(L, gone), { taskId: ID }, chain());
    expect(out4.couldNotCheck).toBeUndefined();
    expect(out4).toMatchObject({ valid: false, reason: expect.stringMatching(/delivery is incomplete: work\.md: 404/) });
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
