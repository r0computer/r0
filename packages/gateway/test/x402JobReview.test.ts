// X402-mainnet review (2026-12-25): one regression test per finding of the independent review of the paid-job code.
// A pretend facilitator that behaves like the chain: a nonce settles once; a second settle of it is clearly refused.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encodePaymentSignatureHeader, decodePaymentRequiredHeader } from '@x402/core/http';
import { createPaidJob, MAIN_NETWORK } from '../src/x402Job.ts';
import { Main2Guard, reconcile, runReconcile, addNonces, SALE_PRICES_USD, startReconcile } from '../src/main2.ts';
import { PRICES } from '../src/x402Prices.ts';
import { PACKS } from '../src/x402.ts';
import { setLogSink } from '../src/log.ts';
import { fullAuth } from './helpers.ts';

setLogSink(() => {});
const PAY_TO = '0x' + '11'.repeat(20), FROM = '0x' + '22'.repeat(20);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r0jr-'));
const body = (o: object) => new TextEncoder().encode(JSON.stringify(o));
const post = (p: string, b: object, h?: string) => ({ method: 'POST', path: p, query: new URLSearchParams(), headers: h ? { 'payment-signature': h } : {}, body: body(b), via: 'ohttp' as const, ip: undefined } as any);
const TX = (n: number) => '0x' + n.toString(16).padStart(64, '0');

function world(o: { main?: boolean; facSays?: 'ok' | 'refuse'; onBase?: () => boolean } = {}) {
  const network = o.main ? MAIN_NETWORK : 'eip155:84532';
  const settledNonces = new Map<string, string>(); let n = 0;
  const fac = {
    calls: [] as string[],
    async getSupported() { return { kinds: [{ x402Version: 2, scheme: 'exact', network }], extensions: [], signers: {} } as any; },
    async verify(p: any) { this.calls.push('verify'); return { isValid: !settledNonces.has(p.payload.authorization.nonce), payer: p.payload.authorization.from } as any; },
    async settle(p: any) {
      this.calls.push('settle'); const k = p.payload.authorization.nonce;
      if (o.facSays === 'refuse' || settledNonces.has(k)) return { success: false, errorReason: 'invalid_nonce', transaction: '', network } as any;
      const tx = TX(++n); settledNonces.set(k, tx); return { success: true, transaction: tx, network } as any;
    },
  };
  const onBase = o.onBase ?? (() => true);
  const lookup = { async height() { return 1n; }, async paid(q: any) { return onBase() ? settledNonces.get(q.nonce) : undefined; }, async confirm(tx: string, q: any) { return onBase() && settledNonces.get(q.nonce) === tx; } };
  const dir = tmp(), cap = new Main2Guard(path.join(dir, 'ledger.jsonl'), path.join(dir, 'off'), Date.now, { walletUsdPerDay: 5, totalUsdPerDay: 5 }, 'Paid', 'jobs');
  const ran: string[] = [];
  const job = (name: string, price = '$0.01', usd = 0.01, run?: () => Promise<any>) => createPaidJob({ name, price, usd, payTo: PAY_TO, network, allowMainnet: o.main, facilitator: fac as any, url: 'x', description: 'x', cap, dir: path.join(dir, 'jobs'),
    lookup: lookup as any, confirmTries: 1, confirmWaitMs: 1, parse: (b) => JSON.parse(new TextDecoder().decode(b)), run: run ?? (async () => { ran.push(name); return { ok: true, body: { from: name } }; }) });
  return { fac, cap, job, ran, settledNonces, dir };
}
async function header(j: any, a: Partial<ReturnType<typeof fullAuth>> = {}, sig = '0xs1') {
  const r: any = await j.handle(post('/x', {}));
  const pr: any = decodePaymentRequiredHeader(r.headers['payment-required']);
  return encodePaymentSignatureHeader({ x402Version: 2, accepted: pr.accepts[0], payload: { signature: sig, authorization: { ...fullAuth(pr.accepts[0], { from: FROM }), ...a } }, resource: pr.resource } as any);
}

describe('X402-mainnet review', () => {
  it('(1) one payment buys one job: the same authorization sent to check and notary at once gives one result', async () => {
    const w = world();
    let release!: () => void; const slow = new Promise<void>((ok) => { release = ok; });
    const check = w.job('check', '$0.01', 0.01, async () => { await slow; w.ran.push('check'); return { ok: true, body: { from: 'check' } }; }), notary = w.job('notary');
    const h = await header(check);
    const a = check.handle(post('/check', {}, h));
    await new Promise((ok) => setTimeout(ok, 20));
    const b: any = await notary.handle(post('/notary', {}, h));                     // while the check still runs
    release();
    expect((await a as any).status).toBe(200);
    expect(b.status).toBe(402); expect(b.body.error).toMatch(/another request/);
    const c: any = await notary.handle(post('/notary', {}, h));                     // and after it finished (kept file)
    expect(c.status).toBe(402); expect(c.body.error).toMatch(/another request/);
    expect(w.ran).toEqual(['check']);
    expect(w.cap.ledger()).toHaveLength(1);
  });
  it('(2) mainnet: a settlement reported but not yet on Base is kept and looked up again; never "nothing was charged"', async () => {
    let shows = false;
    const w = world({ main: true, onBase: () => shows });
    const j = w.job('notary'), h = await header(j);
    const first: any = await j.handle(post('/notary', {}, h));
    expect(first.status).toBe(503); expect(first.body.error).toMatch(/not known yet/);
    const second: any = await j.handle(post('/notary', {}, h));                     // the facilitator now refuses (nonce used), Base still lags
    expect(second.status).toBe(503); expect(JSON.stringify(second.body)).not.toMatch(/Nothing was charged/i);
    shows = true;
    const third: any = await j.handle(post('/notary', {}, h));
    expect(third.status).toBe(200); expect(third.body.payment.tx).toBe(TX(1));
    expect(w.cap.ledger()).toHaveLength(1); expect(w.cap.intents().filter((i) => i.refused)).toEqual([]);
  });
  it('(3) the same payment sent again after its authorization expired still gets the paid result', async () => {
    const w = world();
    const j = w.job('report', '$0.05', 0.05);
    const h = await header(j, { validBefore: String(Math.floor(Date.now() / 1000) + 30) });
    expect(((await j.handle(post('/report', {}, h))) as any).status).toBe(200);
    const late = createPaidJob({ ...({} as any), name: 'report', price: '$0.05', usd: 0.05, payTo: PAY_TO, facilitator: w.fac as any, url: 'x', description: 'x', cap: w.cap, dir: path.join(w.dir, 'jobs'), lookup: { async height() { return 1n; }, async paid() { return undefined; } } as any,
      now: () => Date.now() + 120_000, parse: () => ({}), run: async () => { throw new Error('must not run again'); } });
    const r: any = await late.handle(post('/report', {}, h));
    expect(r.status).toBe(200); expect(r.body.from).toBe('report');
    // a new payment that expired is still refused, and another signature does not get the kept result
    const fresh: any = await late.handle(post('/report', {}, await header(late, { validBefore: String(Math.floor(Date.now() / 1000) + 30) })));
    expect(fresh.status).toBe(402); expect(fresh.body.error).toMatch(/expired/);
    const pr: any = decodePaymentRequiredHeader(((await j.handle(post('/x', {}))) as any).headers['payment-required']);
    const forged = encodePaymentSignatureHeader({ ...JSON.parse(Buffer.from(h, 'base64').toString()), payload: { ...JSON.parse(Buffer.from(h, 'base64').toString()).payload, signature: '0xother' }, accepted: pr.accepts[0] } as any);
    const f: any = await j.handle(post('/report', {}, forged));
    expect(f.status).toBe(402); expect(f.body.error).toMatch(/another signature/);
  });
  it('(4) a clearly refused payment is recorded; its transfer later is a refund, not a stop', async () => {
    const w = world({ facSays: 'refuse' });
    const j = w.job('check'), h = await header(j);
    const r: any = await j.handle(post('/check', {}, h));
    expect(r.status).toBe(402); expect(r.body.error).toMatch(/Nothing was charged/);
    const nonce = JSON.parse(Buffer.from(h, 'base64').toString()).payload.authorization.nonce;
    expect(w.cap.intents().map((i) => [i.nonce, !!i.refused])).toEqual([[nonce, false], [nonce, true]]);
    const refunds = path.join(w.dir, 'refunds.txt');
    const rec = runReconcile(w.cap, [{ tx: TX(9), from: FROM, usd: 0.01, nonce }], refunds);
    expect(rec).toMatchObject({ ok: true, refunds: [TX(9)], unbooked: [] });
    expect(w.cap.stopped()).toBeUndefined();
    expect(fs.readFileSync(refunds, 'utf8')).toContain(`${TX(9)} ${FROM} 0.01 refused-then-paid`);
  });
  it('(5) nonces are read only for transfers of a sale price, once each; reading failures alert after 3 runs and stop after 6', async () => {
    expect([...SALE_PRICES_USD].sort()).toEqual([...new Set([...Object.values(PRICES).map((p) => p.usd), ...PACKS.map((p) => p.usd)])].sort());
    let reads = 0;
    const client = { async getTransactionReceipt() { reads++; return { logs: [] }; } };
    const cache = new Map<string, string>();
    const got = [{ tx: TX(1), from: FROM, usd: 0.000001 }, { tx: TX(2), from: FROM, usd: 0.01 }, { tx: TX(3), from: FROM, usd: 0.02 }];
    await addNonces(client, got, [], { cache }); await addNonces(client, got, [], { cache });
    expect(reads).toBe(1);                                                          // only the 0.01 one, and only once
    const d = tmp(), g = new Main2Guard(path.join(d, 'l.jsonl'), path.join(d, 'off')), alerts: string[] = [];
    const t = startReconcile(g, { client: { async getBlockNumber() { throw new Error('rate limited'); } }, payTo: PAY_TO, stateFile: path.join(d, 's.json'), refundFile: path.join(d, 'r.txt'), everyMs: 5, alert: (l) => alerts.push(l) });
    await new Promise((ok) => setTimeout(ok, 120)); clearInterval(t);
    expect(alerts[0]).toMatch(/3 hours in a row; sales stop after 6/);
    expect(g.stopped()).toMatch(/could not read Base \d+ hours in a row/);
  });
  it('(6) the stop switch holds for an unsettled payment asked for again', async () => {
    const w = world({ main: true, onBase: () => false, facSays: 'refuse' });
    const j = w.job('check'), h = await header(j);
    // the facilitator times out: unclear, kept unsettled
    w.fac.settle = async () => { throw new Error('timeout'); };
    expect(((await j.handle(post('/check', {}, h))) as any).status).toBe(503);
    w.cap.stop('by hand');
    let settled = 0; w.fac.settle = async () => { settled++; return { success: true, transaction: TX(5) } as any; };
    const r: any = await j.handle(post('/check', {}, h));
    expect(r.status).toBe(429); expect(r.body.error).toMatch(/paused[^]*not settled/);
    expect(settled).toBe(0);
  });
  it('the dust rule is unchanged: a small transfer r0 never asked for is listed, not a stop', () => {
    expect(reconcile([], [{ tx: TX(1), from: FROM, usd: 0.01 }])).toMatchObject({ ok: true, small: [TX(1)] });
  });
});
