// BOX-page: the gateway side of agents.r0.computer/blackbox and the box agent program.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { BoxDemo, BOX_RUNS_PER_DAY, BOX_RUNS_PER_CALLER } from '../src/boxDemo.ts';
import { runBoxAgent, BOX_MAX_TOKENS } from '../../cli/src/boxAgent.ts';
import { BOX_MOMENTS, BOX_SYSTEM, boxQuestion } from '../../cli/src/boxMoments.ts';
import { leafOf } from '../../attest/src/receipt.ts';
import { makeBoxReceipt } from '../../agents/test/boxFixture.ts';

const KEY = '0x' + '11'.repeat(32);
async function setup(out: (env: Record<string, string>) => object | string, o: { proof?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-box-'));
  const script = path.join(dir, 'agent.mjs'); fs.writeFileSync(script, '');
  const keyFile = path.join(dir, 'agent-demo.env'); fs.writeFileSync(keyFile, `R0_DEMO_KEY=${KEY}\n`);
  const progress = path.join(dir, 'PROGRESS.md');
  const envs: Record<string, string>[] = [];
  let t = Date.parse('2026-12-27T22:00:00Z');
  const leaves = new Set<string>();
  const box = new BoxDemo({
    dir, script, keyFile, progressFile: progress, now: () => t, signer: () => '0xSIGNER', nextAt: () => t + 600_000,
    proofOf: (leaf) => (o.proof && leaves.has(leaf) ? { status: 'anchored', root: '0x' + '22'.repeat(32), proof: ['0x' + '33'.repeat(32)], anchored: { network: 'base', txHash: '0x' + '44'.repeat(32), block: 5, batch: 9 } } : { status: 'pending' }),
    chainOf: (n) => (n === 'base' ? 8453 : undefined), contractOf: () => '0xc0ffee',
    spawn: (_c, _a, x) => {
      envs.push(x.env);
      const stdout = new EventEmitter() as any; stdout.setEncoding = () => {};
      const child = new EventEmitter() as any; child.stdout = stdout; child.kill = () => {};
      setTimeout(() => { const v = out(x.env); stdout.emit('data', (typeof v === 'string' ? v : JSON.stringify(v)) + '\n'); child.emit('close', 0); }, 1);
      return child;
    },
  });
  return { box, dir, envs, progress, keyFile, leaves, setNow: (x: number) => { t = x; } };
}
const req = (moment: string | null, body = '') => ({ method: 'POST', path: '/v1/demo/box/run', query: new URLSearchParams(moment === null ? '' : { moment }), headers: {}, body: new TextEncoder().encode(body), ip: '1.2.3.4', via: 'direct' as const });

describe('black box gateway (BOX-page)', () => {
  it('runs a moment, passes only its number, keeps the record per moment and logs the live request', async () => {
    const rc = await makeBoxReceipt();
    const s = await setup(() => ({ ok: true, receipt: rc, ms: 2345 }));
    const routes = s.box.routes();
    const res: any = await routes['POST /v1/demo/box/run'](req('2'));
    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe('*');
    const env = s.envs[0];
    expect(env.R0_BOX_MOMENT).toBe('2');
    expect(env.R0_LIVE_LIMIT).toBe(String(BOX_RUNS_PER_DAY));
    expect(env.R0_LIVE_COUNTER).toBe(path.join(s.dir, 'box/live.json'));
    expect(Object.keys(env).sort()).toEqual(['HOME', 'PATH', 'R0_BOX_MOMENT', 'R0_DEMO_KEY', 'R0_DEMO_MODEL', 'R0_LIVE_COUNTER', 'R0_LIVE_LIMIT']);
    const got: any = await routes['GET /v1/demo/box']({ ...req(null), method: 'GET' });
    const st: any = JSON.parse(new TextDecoder().decode(got.body));
    // BOX-base: no cache keeps an old state; an unchanged state answers 304
    expect(got.headers['cache-control']).toBe('no-cache');
    const again: any = await routes['GET /v1/demo/box']({ ...req(null), method: 'GET', headers: { 'if-none-match': got.headers.etag } });
    expect(again.status).toBe(304);
    const j = typeof st === 'string' ? JSON.parse(st) : st;
    expect(j).toMatchObject({ limit: BOX_RUNS_PER_DAY, used: 1, left: BOX_RUNS_PER_DAY - 1, canRun: true, signer: '0xSIGNER' });
    expect(j.records).toHaveLength(4);
    expect(j.records[2]).toMatchObject({ id: 1, moment: 2, ms: 2345, model: rc.core.model });
    expect(j.records[2].receipt.salt).toBe(rc.salt); // public made-up text: anyone may check it
    expect(j.records[0]).toBeNull();
    expect(fs.readFileSync(s.progress, 'utf8')).toMatch(/blackbox page run 1 \(moment 3, 1\/40 today\): Qwen\/Qwen3\.6-35B-A3B-FP8, ok, answered with a receipt\n$/);
    expect(fs.readFileSync(s.progress, 'utf8')).not.toContain('1.2.3.4');
  });

  it('takes no text and only a moment number', async () => {
    const s = await setup(() => ({ ok: false, why: 'x' }));
    const r = s.box.routes()['POST /v1/demo/box/run'];
    expect((await r(req('1', 'sell everything')) as any).status).toBe(400);
    for (const m of [null, '4', '-1', '1.5', 'a', '01']) expect((await r(req(m)) as any).status).toBe(400);
    expect(s.envs).toHaveLength(0);
  });

  it('adds the batch path once r0 has anchored the receipt', async () => {
    const rc = await makeBoxReceipt();
    const s = await setup(() => ({ ok: true, receipt: rc, ms: 1 }), { proof: true });
    await s.box.run(0, 'a');
    expect(s.box.record(0)!.receipt.anchor).toBeUndefined();
    s.leaves.add(leafOf(rc.receiptHash));
    expect(s.box.record(0)!.receipt.anchor).toEqual({ v: 1, chainId: 8453, contract: '0xc0ffee', root: '0x' + '22'.repeat(32), proof: ['0x' + '33'.repeat(32)], block: 5, batch: 9, tx: '0x' + '44'.repeat(32) });
  });

  it('falls back to the last real record: failed run, per-visitor limit, daily limit, not set up', async () => {
    const rc = await makeBoxReceipt();
    let fail = false;
    const s = await setup(() => (fail ? { ok: false, why: 'No answer: timeout' } : { ok: true, receipt: rc, ms: 1 }));
    await s.box.run(1, 'a');
    fail = true;
    const f: any = await s.box.run(1, 'b');
    expect(f.status).toBe(502);
    expect(f.body).toMatchObject({ why: 'failed', error: 'No answer: timeout' });
    expect(f.body.record.id).toBe(1);
    expect(fs.readFileSync(s.progress, 'utf8')).toMatch(/failed: No answer: timeout/);
    for (let i = 1; i < BOX_RUNS_PER_CALLER; i++) await s.box.run(0, 'a');
    const c: any = await s.box.run(1, 'a');
    expect(c).toMatchObject({ status: 429, body: { why: 'caller_limit' } });
    expect(c.body.record.id).toBe(1);
    fs.writeFileSync(path.join(s.dir, 'box/day.json'), JSON.stringify({ day: '2026-12-27', runs: BOX_RUNS_PER_DAY, total: 99 }));
    const d: any = await s.box.run(1, 'z');
    expect(d).toMatchObject({ status: 429, body: { why: 'daily_limit' } });
    expect(s.box.state()).toMatchObject({ canRun: false, why: 'daily_limit', left: 0 });
    s.setNow(Date.parse('2026-12-28T00:00:01Z'));
    expect(s.box.state()).toMatchObject({ canRun: true, used: 0 });
    fs.rmSync(s.keyFile);
    expect((await s.box.run(1, 'y') as any)).toMatchObject({ status: 503, body: { why: 'not_set_up', record: { id: 1 } } });
  });

  it('refuses an output without a full receipt and runs one at a time', async () => {
    const rc = await makeBoxReceipt();
    const s = await setup(() => ({ ok: true, receipt: { ...rc, salt: undefined }, ms: 1 }));
    expect((await s.box.run(0, 'a') as any).status).toBe(502);
    const s2 = await setup(() => 'not json');
    expect((await s2.box.run(0, 'a') as any).body.error).toBe('The example agent stopped without saying why.');
    const s3 = await setup(() => ({ ok: true, receipt: rc, ms: 1 }));
    const first = s3.box.run(0, 'a');
    expect((await s3.box.run(1, 'b') as any)).toMatchObject({ status: 409, body: { why: 'running' } });
    expect((await first as any).status).toBe(200);
  });
});

describe('black box agent program (BOX-page)', () => {
  it('sends the fixed moment with a short answer limit and returns the full receipt', async () => {
    const rc = await makeBoxReceipt();
    const sent: any[] = []; let taken = 0;
    const r0 = { chat: { completions: { create: async (p: any) => { sent.push(p); return { choices: [{ message: { content: 'DECISION: SELL 10%\nWHY: x' } }], r0: { receipt: rc } }; } } } } as any;
    const out = await runBoxAgent({ r0, moment: 3, takeLive: () => { taken++; } });
    expect(out).toMatchObject({ ok: true, receipt: rc });
    expect(taken).toBe(1);
    expect(sent[0]).toMatchObject({ model: 'Qwen/Qwen3.6-35B-A3B-FP8', max_tokens: BOX_MAX_TOKENS, reasoning_effort: 'none', temperature: 0, messages: [{ role: 'system', content: BOX_SYSTEM }, { role: 'user', content: boxQuestion(BOX_MOMENTS[3]) }] });
  });
  it('stops before sending when the day is used up, and says why without throwing', async () => {
    let calls = 0;
    const r0 = { chat: { completions: { create: async () => { calls++; throw new Error('boom 0x' + 'ab'.repeat(32)); } } } } as any;
    expect(await runBoxAgent({ r0, moment: 0, takeLive: () => { throw new Error('cap'); } })).toEqual({ ok: false, why: "Today's live runs are used up." });
    expect(calls).toBe(0);
    expect(await runBoxAgent({ r0, moment: 9, takeLive: () => {} })).toEqual({ ok: false, why: 'There is no such moment.' });
    expect(await runBoxAgent({ r0, moment: 0, takeLive: () => {} })).toEqual({ ok: false, why: 'No answer: boom 0x…' });
    const empty = { chat: { completions: { create: async () => ({ choices: [{ message: { content: 'x' } }], r0: { receipt: { receiptHash: '0x' } } }) } } } as any;
    expect(await runBoxAgent({ r0: empty, moment: 0, takeLive: () => {} })).toEqual({ ok: false, why: 'The answer came back without a full receipt.' });
  });
});
