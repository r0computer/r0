// U-refund, U-payresume: credits of a request without an answer, and an interrupted purchase, against the real gateway code.
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fullAuth } from '../../gateway/test/helpers.ts';
const store = new Map<string, string>();
vi.mock('../src/lib/vault.ts', () => ({
  get: async (k: string) => (store.has(k) ? JSON.parse(store.get(k)!) : undefined),
  put: async (k: string, v: unknown) => { store.set(k, JSON.stringify(v)); },
  del: async (k: string) => { store.delete(k); },
}));
const credits = await import('../src/lib/credits.ts');
const { createApp } = await import('../../gateway/src/app.ts');
const { createPayments } = await import('../../gateway/src/x402.ts');
const { MockUpstream } = await import('../../gateway/src/upstream/mock.ts');
const { CreditIssuer } = await import('../../gateway/src/credits.ts');
const { loadOrCreateGatewayKey } = await import('../../gateway/src/ohttpLayer.ts');
const { setLogSink } = await import('../../gateway/src/log.ts');
const { inProcessFetch } = await import('../../gateway/test/helpers.ts');
const { prepareToken, finalizeSaved, spentId } = await import('../../attest/src/credits.ts');
const { buyCall } = await import('../../attest/src/buyCall.ts');
const { ohttpFetch, setRelayBusyWait } = await import('../../attest/src/client.ts');
const { b64url, b64urlDecode } = await import('../../attest/src/bytes.ts');
const { encodePaymentSignatureHeader, decodePaymentRequiredHeader } = await import('@x402/core/http');

let real: typeof fetch, gateway: typeof fetch, handle: any, cfg: any, issuer: any;
/** What the gateway answers on /credits/buy, reached only through the relay. */
let till: (r: any) => any, buyVia: string[] = [];
const mode = { net: 'ok' as 'ok' | 'down' | 'lost' | 'busy' | 'hang' };
const net = (async (u: any, i?: any) => {
  if (mode.net === 'down') throw new TypeError('Failed to fetch');
  if (mode.net === 'hang') return new Promise((_, no) => i.signal?.addEventListener('abort', () => no(i.signal.reason)));
  if (mode.net === 'busy') return new Response('{"error":"slow down"}', { status: 429 });
  const r = await real(u, i);
  if (mode.net === 'lost') { await r.arrayBuffer(); throw new TypeError('Failed to fetch'); }
  return r;
}) as typeof fetch;
const mint = async (n: number) => {
  const p = await Promise.all(Array.from({ length: n }, () => prepareToken(issuer.publicKeyBytes)));
  const s = await issuer.issue(p.map((x) => x.request));
  return Promise.all(p.map((x, i) => x.finalize(s[i])));
};
/** A chat request the gateway burns the credits of (or refuses), as send.ts makes it. */
const spend = async (tokens: string[]) => {
  const r = await ohttpFetch({ relayUrl: '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs }, 'POST', '/v1/test-spend', [['x-r0-credits', tokens.join(',')]]);
  for await (const _ of r.body) { /* read to the end */ }
};
const failure = async (f: () => Promise<unknown>) => { try { await f(); } catch (e) { return e as any; } throw new Error('should have failed'); };
const usage = () => JSON.parse(store.get('usage') ?? '[]') as { kind: string; credits: number }[];

beforeAll(async () => {
  setLogSink(() => {}); setRelayBusyWait(1);
  issuer = await CreditIssuer.create();
  const app = createApp({ upstream: await MockUpstream.create(0), issuer, gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, relayLimitPerMin: 10000, maxBody: 1_500_000,
    extraRoutes: { 'POST /credits/buy': async (r: any) => { buyVia.push(`${r.via} ${r.ip ?? '-'}`); return till(r); }, 'POST /v1/test-spend': async (r: any) => { await issuer.redeem(r.headers['x-r0-credits'].split(',')); return { status: 200, headers: {}, body: { ok: true } }; } } } as any);
  handle = app.handle;
  real = gateway = inProcessFetch(handle);
  cfg = await (await real('/api/config')).json();
  vi.stubGlobal('fetch', net);
});
beforeEach(() => { store.clear(); mode.net = 'ok'; });

describe('U-refund', () => {
  it('a request that never left: the credits come back after a check that names one of them', async () => {
    await credits.importTokens(cfg, await mint(5));
    const t = await credits.take(cfg, 3, 'm');
    mode.net = 'down';
    const e = await failure(() => spend(t));
    expect(e.noResponse).toBe(true);
    expect(await credits.afterFailure(cfg, t, e, 'm')).toBe('later');
    expect(await credits.balance(cfg)).toBe(2);
    expect(await credits.checkDoubt(cfg)).toBe(0); // too soon
    expect(await credits.checkDoubt(cfg, 0)).toBe(0); // still offline: kept
    mode.net = 'ok';
    expect(await credits.checkDoubt(cfg, 0)).toBe(3);
    expect(await credits.balance(cfg)).toBe(5);
    expect(usage().at(-1)).toMatchObject({ kind: 'refund', credits: 3, model: 'm' });
    expect(await credits.checkDoubt(cfg, 0)).toBe(0); // once only
  });
  it('a request that arrived and lost its answer: the credits stay spent', async () => {
    await credits.importTokens(cfg, await mint(3));
    const t = await credits.take(cfg, 2, 'm');
    mode.net = 'lost';
    const e = await failure(() => spend(t));
    expect(await credits.afterFailure(cfg, t, e, 'm')).toBe('later');
    mode.net = 'ok';
    expect(await credits.checkDoubt(cfg, 0)).toBe(0);
    expect(await credits.balance(cfg)).toBe(1);
    expect(store.get('credits-doubt')).toBe('[]');
  });
  it('refused by the relay limit, by the gateway, or for the wrong price: back at once; an answer that started: spent', async () => {
    await credits.importTokens(cfg, await mint(2));
    mode.net = 'busy';
    let t = await credits.take(cfg, 2, 'm');
    const e = await failure(() => spend(t));
    expect(e.notSent).toBe(true);
    for (const err of [e, { status: 502, message: 'provider unavailable' }, { status: 402, message: 'this message needs 4 credit(s)' }]) {
      expect(await credits.afterFailure(cfg, t, err, 'm')).toBe('back');
      expect(await credits.balance(cfg)).toBe(2);
      t = await credits.take(cfg, 2, 'm');
    }
    expect(await credits.afterFailure(cfg, t, { status: 502, started: true, message: 'x' }, 'm')).toBe('spent');
    expect(await credits.balance(cfg)).toBe(0);
  });
  it('"token already spent": each token is asked about and only the good ones come back', async () => {
    const t = await mint(3);
    await issuer.redeem([t[1]]);
    expect(await credits.afterFailure(cfg, t, { status: 402, message: 'token already spent' }, 'm')).toBe('later');
    expect(await credits.checkDoubt(cfg, 0)).toBe(2);
    expect(JSON.parse(store.get('credits')!).tokens).toEqual([t[0], t[2]]);
  });
  it('U-stop: Stop ends a hanging request at once and the credits come back; a stopped wait or an already stopped send is not sent', async () => {
    const opts = { relayUrl: '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs };
    await credits.importTokens(cfg, await mint(2));
    const t = await credits.take(cfg, 2, 'm'), ac = new AbortController();
    mode.net = 'hang';
    const p = failure(() => ohttpFetch(opts, 'POST', '/v1/test-spend', [['x-r0-credits', t.join(',')]], undefined, false, ac.signal));
    setTimeout(() => ac.abort(), 20);
    const e = await p;
    expect(e.noResponse).toBe(true);
    expect(await credits.afterFailure(cfg, t, e, 'm')).toBe('later');
    mode.net = 'ok';
    expect(await credits.checkDoubt(cfg, 0)).toBe(2);
    expect((await failure(() => ohttpFetch(opts, 'POST', '/v1/test-spend', [], undefined, false, ac.signal))).notSent).toBe(true);
    mode.net = 'busy'; setRelayBusyWait(60_000);
    const ac2 = new AbortController(); setTimeout(() => ac2.abort(), 20);
    expect((await failure(() => ohttpFetch(opts, 'POST', '/v1/test-spend', [], undefined, false, ac2.signal))).notSent).toBe(true);
    setRelayBusyWait(1);
  });
  it('a connection lost before the status of the answer is unknown, not spent; tokens of an old issuer key are dropped', async () => {
    const t = await mint(2);
    expect(await credits.afterFailure(cfg, t, new Error('empty response'), 'm')).toBe('later');
    expect(await credits.checkDoubt(cfg, 0)).toBe(2);
    store.set('credits-doubt', JSON.stringify([{ tokens: await mint(1), key: 'old-key' }]));
    expect(await credits.checkDoubt(cfg, 0)).toBe(0);
    expect(await credits.balance(cfg)).toBe(2); expect(store.get('credits-doubt')).toBe('[]');
  });
  it('an incognito message leaves no time, model or usage entry', async () => {
    const t = await mint(1);
    await credits.afterFailure(cfg, t, { noResponse: true }, 'secret-model', true);
    expect(JSON.parse(store.get('credits-doubt')!)).toEqual([{ tokens: t, key: cfg.issuerKey, quiet: true }]);
    expect(await credits.checkDoubt(cfg, 0)).toBe(1);
    expect(usage()).toEqual([]);
  });
  it('a refunded web search is marked, at once and after asking, so the answer still counts in the history', async () => {
    const t = await mint(2);
    await credits.afterFailure(cfg, [t[0]], { noResponse: true }, 'm', false, undefined, true);
    expect(await credits.checkDoubt(cfg, 0)).toBe(1);
    await credits.afterFailure(cfg, [t[1]], { status: 503 }, 'm', false, undefined, true);
    expect(usage()).toMatchObject([{ kind: 'refund', model: 'm', search: true }, { kind: 'refund', model: 'm', search: true }]);
  });
  it('the check works only through the relay and only for well-formed ids', async () => {
    const [t] = await mint(1);
    expect((await real('/api/v1/credits/spent', { method: 'POST', body: JSON.stringify({ id: spentId(t) }) })).status).toBe(403);
    const r = await ohttpFetch({ relayUrl: '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs }, 'POST', '/v1/credits/spent', [], new TextEncoder().encode('{"id":"zz"}'));
    expect(r.status).toBe(400);
  });
});

describe('U-payresume', () => {
  const settledFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0-settled-')), 'settled.txt');
  const fac = { settles: 0, async getSupported() { return { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }], extensions: [], signers: {} }; },
    async verify() { return this.settles ? { isValid: false, invalidReason: 'nonce_used' } : { isValid: true, payer: '0xabc' }; },
    async settle() { this.settles++; return { success: true, transaction: '0xtx', network: 'eip155:84532', payer: '0xabc' }; } };
  const shop = () => { const { routes } = createPayments(issuer, { payTo: '0x' + '11'.repeat(20), network: 'eip155:84532', facilitator: fac as any, settledFile });
    till = (r) => routes['POST /credits/buy'](r); };
  const call = (body: string, header?: string) => buyCall({ relayUrl: '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs }, 'p100', body, header);
  it('a purchase whose answer was lost is finished later: paid once, credits once, also after a gateway restart', async () => {
    const pend = await Promise.all(Array.from({ length: 100 }, () => prepareToken(issuer.publicKeyBytes)));
    const body = JSON.stringify({ requests: pend.map((p) => b64url(p.request)) });
    shop(); buyVia = [];
    const pr = decodePaymentRequiredHeader((await call(body)).paymentRequired!);
    const header = encodePaymentSignatureHeader({ x402Version: 2, accepted: pr.accepts[0], payload: { signature: '0x', authorization: fullAuth(pr.accepts[0]) } } as any);
    store.set('credits-buying', JSON.stringify({ pack: 'p100', credits: 100, issuerKey: cfg.issuerKey, header, body, saved: pend.map((p) => p.save()), at: new Date().toISOString() }));
    mode.net = 'lost';
    await expect(credits.resumeBuy(cfg)).rejects.toThrow(/not confirmed yet/);
    expect(fac.settles).toBe(1); expect(await credits.balance(cfg)).toBe(0);
    mode.net = 'ok'; shop(); // restarted: knows the purchase from its file
    expect(await credits.resumeBuy(cfg)).toMatchObject({ credits: 100, tx: '0xtx' });
    expect(fac.settles).toBe(1); expect(await credits.balance(cfg)).toBe(100);
    expect(await credits.resumeBuy(cfg)).toBeUndefined();
    expect(await issuer.redeem(JSON.parse(store.get('credits')!).tokens.slice(0, 2))).toMatchObject({ ok: true }); // real tokens
    expect(new Set(buyVia)).toEqual(new Set(['ohttp -'])); // the gateway's purchase code never sees an address
  });
  it('two tabs buying at once: both purchases are kept and both are credited', async () => {
    const one = async (n: number) => {
      const pend = await Promise.all(Array.from({ length: 2 }, () => prepareToken(issuer.publicKeyBytes)));
      return { pack: 'p' + n, credits: 2, issuerKey: cfg.issuerKey, header: 'h' + n, body: JSON.stringify({ requests: pend.map((p) => b64url(p.request)) }), saved: pend.map((p) => p.save()), at: new Date().toISOString() };
    };
    const [a, b2] = [await one(1), await one(2)];
    let down = 'h2';
    till = async (r) => r.headers['payment-signature'] === down ? { status: 503, headers: {}, body: { error: 'later' } }
      : { status: 200, headers: {}, body: { responses: (await issuer.issue(JSON.parse(new TextDecoder().decode(r.body)).requests.map(b64urlDecode))).map(b64url), tx: '0x1' } };
    store.set('credits-buying', JSON.stringify([a, b2]));
    expect(await credits.resumeBuy(cfg)).toMatchObject({ credits: 2 });
    expect(JSON.parse(store.get('credits-buying')!).map((x: any) => x.header)).toEqual(['h2']); // the other one is still there
    down = '';
    expect(await credits.resumeBuy(cfg)).toMatchObject({ credits: 2 });
    expect(await credits.balance(cfg)).toBe(4); expect(store.has('credits-buying')).toBe(false);
  });
  it('an old purchase ends only when the gateway says it was not paid, never on an outage or a stray error', async () => {
    const old = { pack: 'p100', credits: 1, issuerKey: cfg.issuerKey, header: 'h', body: '{}', saved: [], at: new Date(Date.now() - 3600_000).toISOString() };
    store.set('credits-buying', JSON.stringify(old)); // also the single-object format
    for (const status of [503, 429, 403, 404]) {
      till = async () => ({ status, headers: {}, body: { error: 'x' } });
      await expect(credits.resumeBuy(cfg)).rejects.toThrow(/not confirmed yet/);
      expect(store.has('credits-buying')).toBe(true);
    }
    // The relay itself fails or refuses: nothing is known about the payment, so it is kept.
    for (const status of [402, 429, 502]) {
      real = (async () => new Response('{"error":"payment invalid: expired"}', { status })) as any;
      await expect(credits.resumeBuy(cfg)).rejects.toThrow(/not confirmed yet/);
      expect(store.has('credits-buying')).toBe(true);
    }
    real = gateway;
    till = async () => ({ status: 402, headers: {}, body: { error: 'payment invalid: expired' } });
    await expect(credits.resumeBuy(cfg)).rejects.toMatchObject({ dropped: true });
    expect(store.has('credits-buying')).toBe(false);
  });
  it('the same payment with other token requests gets nothing', async () => {
    const pend = await Promise.all(Array.from({ length: 100 }, () => prepareToken(issuer.publicKeyBytes)));
    shop(); const body = JSON.stringify({ requests: pend.map((p) => b64url(p.request)) });
    const pr = decodePaymentRequiredHeader((await call(body)).paymentRequired!);
    const r = await call(body, encodePaymentSignatureHeader({ x402Version: 2, accepted: pr.accepts[0], payload: { signature: '0x', authorization: fullAuth(pr.accepts[0]) } } as any));
    expect(r.status).toBe(402); expect(fac.settles).toBe(1);
  });
});
void b64urlDecode;

describe('U-freeclaim: free credits survive a lost answer', () => {
  let ip = 0;
  /** Every test comes from an address of its own; `sent` keeps what reached the gateway. */
  const from = async (f: () => Promise<void>) => {
    const sent: string[] = [], there = inProcessFetch(handle, `10.9.0.${++ip}`);
    real = (async (u: any, i?: any) => { if (String(u).endsWith('/credits/free')) sent.push(i.body); return there(u, i); }) as typeof fetch;
    try { await f(); } finally { real = gateway; }
    return sent;
  };
  it('asks again with the same blinded requests and gets the credits once', async () => {
    const sent = await from(async () => {
      mode.net = 'lost';
      expect((await failure(() => credits.claimFree(cfg, 20))).message).toMatch(/asked for again on their own/);
      expect(await credits.balance(cfg)).toBe(0);
      expect(await credits.freeOpen()).toBe(true);
      mode.net = 'ok';
      expect(await credits.claimFree(cfg, 20)).toBe(20); // the day's allowance was already counted: without the fix this is refused
      expect(await credits.balance(cfg)).toBe(20);
      expect(await credits.freeOpen()).toBe(false);
      expect(usage().filter((x) => x.kind === 'free')).toMatchObject([{ credits: 20 }]);
      await spend(await credits.take(cfg, 2)); // they are good credits
      expect((await failure(() => credits.claimFree(cfg, 20))).message).toMatch(/used up/); // a new claim is still counted
      expect(await credits.freeOpen()).toBe(false);
    });
    expect(sent).toHaveLength(3); expect(sent[1]).toBe(sent[0]); expect(sent[2]).not.toBe(sent[0]);
  });
  it('the same claim never gives a second credit, and is answered a few times only', async () => {
    await from(async () => {
      const pend = await Promise.all(Array.from({ length: 20 }, () => prepareToken(issuer.publicKeyBytes)));
      const saved = pend[0].save(), unblind = async (g: string[]) => (await finalizeSaved(issuer.publicKeyBytes, [saved], [b64urlDecode(g[0])]))[0];
      const ask = () => real('/api/credits/free', { method: 'POST', body: JSON.stringify({ requests: pend.map((p) => b64url(p.request)) }) });
      const got: string[][] = [], codes: number[] = [];
      for (let i = 0; i < 7; i++) { const r = await ask(), j: any = await r.json(); codes.push(r.status); if (r.ok) got.push(j.responses); }
      expect(codes).toEqual([200, 200, 200, 200, 200, 200, 429]);
      for (const g of got) expect(g).toEqual(got[0]); // byte for byte the same signatures
      expect((await issuer.redeem([await unblind(got[0])])).ok).toBe(true);
      expect(await issuer.redeem([await unblind(got[1])])).toMatchObject({ ok: false, reason: 'token already spent' }); // the same credit
    });
  });
  it('a crash after the credits were added does not add them again', async () => {
    await from(async () => {
      mode.net = 'lost'; await failure(() => credits.claimFree(cfg, 20)); mode.net = 'ok';
      const open = store.get('credits-free')!;
      await credits.claimFree(cfg, 20); await credits.take(cfg, 20); // added and spent
      store.set('credits-free', open);
      await failure(() => credits.claimFree(cfg, 20));
      expect(await credits.balance(cfg)).toBe(0);
    });
  });
  it('a claim that never reached r0, or belongs to an old issuer key, costs nothing', async () => {
    const sent = await from(async () => {
      mode.net = 'down'; await failure(() => credits.claimFree(cfg, 20)); mode.net = 'ok';
      const p = JSON.parse(store.get('credits-free')!); store.set('credits-free', JSON.stringify({ ...p, issuerKey: 'old' }));
      expect(await credits.claimFree(cfg, 20)).toBe(20);
    });
    expect(sent).toHaveLength(1);
  });
});
