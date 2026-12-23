// S1d: the Shielded route. Strict zero-retention endpoints only, pinned, no identifiers upstream, blind credits through
// the relay only, a hard daily spend cap, and off unless switched on.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';
import { ShieldedService, SpendCap, fromZdrList, cleanMessages, estimateUsd, shieldedFromEnv, ZDR_LIST, CHAT_URL, SHIELDED_START, demoShieldedFetch, DEMO_SHIELDED_START } from '../src/shielded.ts';
import { inProcessFetch } from './helpers.ts';
import { prepareToken, TICKET_ORIGIN, SHIELDED_CREDIT_ORIGIN, spentId } from '../../attest/src/credits.ts';
import { InviteBook } from '../src/shieldedTickets.ts';
import { shieldedChat } from '../../attest/src/shieldedChat.ts';
import { b64url, b64urlDecode } from '../../attest/src/bytes.ts';

const ep = (model_id: string, tag: string, o: Record<string, unknown> = {}) => ({ model_id, provider_name: 'P', tag, safety_retention: false, status: 0, context_length: 200_000, max_completion_tokens: 64_000, pricing: { prompt: '0.000001', completion: '0.000004' }, ...o });
const LIST = { data: [
  ep('anthropic/claude-haiku-5.5', 'google-vertex/global', { pricing: { prompt: '0.0000001', completion: '0.0000005', overrides: [{ prompt: '0.0000005', completion: '0.0000025' }] } }),
  ep('anthropic/claude-haiku-5.5', 'amazon-bedrock'),
  ep('anthropic/claude-haiku-5.5', 'anthropic', { safety_retention: true }),
  ep('openai/gpt-6-luna', 'openai', { provider_name: 'OpenAI' }),
  ep('openai/gpt-6-luna', 'azure', { provider_name: 'Azure' }),
  ep('x-ai/grok-4.6', 'xai', { safety_retention: true }),
  ep('someone/not-on-the-list', 'x'),
  ep('deepseek/deepseek-v4-pro', 'deepinfra', { status: -2 }),
] };
const logs: string[] = [];
beforeAll(() => setLogSink((l) => logs.push(l)));
afterEach(() => { delete process.env.R0_SHIELDED; });

describe('S1d: which models, at what price', () => {
  it('only starting models with a strict endpoint; OpenAI only at Azure; the highest price of any endpoint and tier', () => {
    const ms = fromZdrList(LIST, 0.001);
    expect(ms.map((m) => m.id)).toEqual(['shielded/anthropic/claude-haiku-5.5', 'shielded/openai/gpt-6-luna']);
    const h = ms[0];
    expect(h.tags).toEqual(['google-vertex/global', 'amazon-bedrock']);
    expect(h.inPerTok).toBe(0.000001); expect(h.outPerTok).toBe(0.000004);
    expect(h.maxOutput).toBe(4096);
    expect(h.credits).toBe(Math.ceil((4000 * 0.000001 + 1000 * 0.000004) / 0.001)); // 8
    expect(ms[1].tags).toEqual(['azure']);
    expect(SHIELDED_START.some((s) => /abliterat/i.test(s.id))).toBe(false);
    expect(fromZdrList({ data: [ep('anthropic/claude-haiku-5.5', 't', { pricing: { prompt: '1', completion: '1' } })] }, 0.001)).toEqual([]); // absurd price
    expect(fromZdrList('nonsense', 0.001)).toEqual([]);
  });

  it('S1-more: the hourly recheck hides a model whose last strict endpoint went, follows a price change, and lists nothing after 3 hours without the list', async () => {
    let list: unknown = { data: [ep('anthropic/claude-haiku-5.5', 'a', { supported_parameters: ['reasoning'] }), ep('openai/gpt-6-luna', 'azure', { provider_name: 'Azure' })] }, ok = true, t = Date.parse('2026-12-22T12:00:00Z');
    const svc = new ShieldedService({ key: () => 'k', creditUsd: 0.001, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'r0-shr-')), now: () => t,
      fetchImpl: (async () => (ok ? new Response(JSON.stringify(list)) : new Response('', { status: 503 }))) as typeof fetch });
    await svc.refresh();
    expect(svc.models().map((m) => m.id)).toEqual(['shielded/anthropic/claude-haiku-5.5', 'shielded/openai/gpt-6-luna']);
    expect(svc.models()[0]).toMatchObject({ reasoning: true, recommended: true }); expect(svc.models()[1].reasoning).toBeUndefined();
    list = { data: [ep('anthropic/claude-haiku-5.5', 'a', { pricing: { prompt: '0.00001', completion: '0.00004' } }), ep('openai/gpt-6-luna', 'azure', { provider_name: 'Azure', safety_retention: true })] };
    t += 3600_000; await svc.refresh();
    expect(svc.models().map((m) => m.id)).toEqual(['shielded/anthropic/claude-haiku-5.5']); // its only endpoint now keeps a safety copy
    expect(svc.models()[0].credits).toBe(80); // ten times the price
    ok = false; t += 2 * 3600_000; await svc.refresh();
    expect(svc.models().length).toBe(1); // a short outage keeps the last good list
    t += 2 * 3600_000; await svc.refresh();
    expect(svc.models()).toEqual([]); // more than 3 hours without the list: nothing is offered
  });

  it('messages: text only, one leading system message, ending with the user', () => {
    expect(cleanMessages([{ role: 'system', content: 'a' }, { role: 'user', content: 'b' }])).toHaveLength(2);
    expect(cleanMessages([{ role: 'user', content: [{ type: 'image_url' }] }])).toBeUndefined();
    expect(cleanMessages([{ role: 'user', content: 'a' }, { role: 'system', content: 'b' }])).toBeUndefined();
    expect(cleanMessages([{ role: 'tool', content: 'a' }])).toBeUndefined();
    expect(cleanMessages([{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }])).toBeUndefined();
  });

  it('the spend cap holds across reservations, rolls over at UTC midnight and survives a restart', () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0-cap-')), 'spend.json');
    let now = Date.parse('2026-12-22T23:00:00Z');
    const c = new SpendCap(f, 5, () => now);
    expect(c.reserve(3)).toBe(true);
    expect(c.reserve(2.5)).toBe(false); // 3 reserved + 2.5 > 5
    c.settle(3, 4.2);
    expect(c.reserve(1)).toBe(false);
    expect(c.reserve(0.7)).toBe(true);
    expect(new SpendCap(f, 5, () => now).state().spent).toBeCloseTo(4.2); // a restart keeps the day's spend
    now = Date.parse('2026-12-23T00:00:01Z');
    expect(c.reserve(4.9)).toBe(true);
  });
});

describe('S1d: switched off', () => {
  it('without R0_SHIELDED=1 and a key file nothing is created; /config lists none and the route says so', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-sec-'));
    expect(shieldedFromEnv(dir, () => ({}), { creditUsd: 0.001 })).toBeUndefined();
    process.env.R0_SHIELDED = '1';
    expect(shieldedFromEnv(dir, () => ({}), { creditUsd: 0.001 })).toBeUndefined(); // no key file
    fs.writeFileSync(path.join(dir, 'shielded.env'), 'OPENROUTER_API_KEY=x\n');
    expect(shieldedFromEnv(dir, () => ({ OPENROUTER_API_KEY: 'x' }), { creditUsd: 0.001 })).toBeInstanceOf(ShieldedService);
    delete process.env.R0_SHIELDED;
    expect(shieldedFromEnv(dir, () => ({ OPENROUTER_API_KEY: 'x' }), { creditUsd: 0.001 })).toBeUndefined(); // no owner switch
    const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 1, relayLimitPerMin: 10, maxBody: 1000 } as any);
    const f = inProcessFetch(app.handle);
    const cfg = await (await f('/api/config')).json();
    expect(cfg.models.length).toBeGreaterThan(0);
    expect(cfg.shielded).toBeUndefined();
  });
});

describe('S1d: a Shielded message through the relay', () => {
  let reasoningChunks: any[] = [];
  let f: typeof fetch, cfg: any, o: any, sent: any[] = [], answer: string[] = [], status = 200, svc: ShieldedService, tIssuer: CreditIssuer, sIssuer: CreditIssuer;
  const fake = (async (url: any, init?: any) => {
    if (String(url) === ZDR_LIST) return new Response(JSON.stringify(LIST));
    expect(String(url)).toBe(CHAT_URL);
    sent.push({ headers: init.headers, body: JSON.parse(init.body) });
    if (status !== 200) return new Response('{"error":"x"}', { status });
    const sse = reasoningChunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + answer.map((d) => `data: ${JSON.stringify({ id: 'gen-1', provider: 'Google', model: 'x', choices: [{ delta: { content: d } }] })}\n\n`).join('')
      + `: OPENROUTER PROCESSING\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, cost: 0.0021 } })}\n\ndata: [DONE]\n\n`;
    return new Response(sse, { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  /** S1f: bought Shielded credits, straight from their issuer (the purchase route has its own test in x402.test.ts) */
  const getCredits = async (n: number) => {
    const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(b64urlDecode(cfg.shielded.creditKey), SHIELDED_CREDIT_ORIGIN)));
    const s = await sIssuer.issue(pend.map((p) => p.request));
    return Promise.all(pend.map((p, i) => p.finalize(s[i])));
  };
  /** free Verified credits: Shielded must refuse them */
  const freeCredits = async (n: number) => {
    const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(b64urlDecode(cfg.issuerKey))));
    const j = await (await f('/api/credits/free', { method: 'POST', body: JSON.stringify({ requests: pend.map((p) => b64url(p.request)) }) })).json();
    return Promise.all(pend.map((p, i) => p.finalize(b64urlDecode(j.responses[i]))));
  };
  /** S1d part 2: tickets straight from the ticket issuer (the invite route has its own tests). */
  const tickets = async (n: number) => {
    const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(tIssuer.publicKeyBytes, TICKET_ORIGIN)));
    const s = await tIssuer.issue(pend.map((p) => p.request));
    return Promise.all(pend.map((p, i) => p.finalize(s[i])));
  };
  const ticket = async () => (await tickets(1))[0];
  const ask = async (text: string, model = 'shielded/anthropic/claude-haiku-5.5') => {
    let out = '', fin: any;
    for await (const ev of shieldedChat(o, { model, messages: [{ role: 'user', content: text }], maxTokens: 50, ticket: await ticket(), credits: (n) => getCredits(cfg.shielded.models.find((m: any) => m.id === model).credits + 0 * n) })) { if (ev.delta) out += ev.delta; if (ev.finish) fin = ev.finish; }
    return { out, fin };
  };
  beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-sh-'));
    tIssuer = await CreditIssuer.create({ origin: TICKET_ORIGIN });
    sIssuer = await CreditIssuer.create({ origin: SHIELDED_CREDIT_ORIGIN });
    svc = new ShieldedService({ key: () => 'test-key-not-real', creditUsd: 0.001, capUsd: 0.05, dataDir: dir, fetchImpl: fake, credits: sIssuer, tickets: { issuer: tIssuer, invites: new InviteBook(path.join(dir, 'inv.json')) } });
    await svc.refresh();
    const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 200, relayLimitPerMin: 1000, maxBody: 1_500_000, shielded: svc });
    f = inProcessFetch(app.handle);
    cfg = await (await f('/api/config')).json();
    o = { relayUrl: '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: f };
  });

  it('/config lists them apart from the verified models, without upstream details', () => {
    expect(cfg.shielded.models.map((m: any) => m.id)).toEqual(['shielded/anthropic/claude-haiku-5.5', 'shielded/openai/gpt-6-luna']);
    expect(cfg.models.some((m: any) => m.id.startsWith('shielded/'))).toBe(false);
    expect(cfg.shielded.ticketKey).toBe(tIssuer.publicKeyB64);
    expect(cfg.shielded.creditKey).toBe(sIssuer.publicKeyB64);
    expect(new Set([cfg.issuerKey, cfg.shielded.ticketKey, cfg.shielded.creditKey]).size).toBe(3);
    expect(Object.keys(cfg.shielded.models[0]).sort()).toEqual(['context', 'credits', 'creditsPer64k', 'family', 'id', 'maxOutput', 'name', 'provider', 'recommended']);
    for (const m of cfg.shielded.models) for (const k of Object.keys(m)) expect(['context', 'credits', 'creditsPer64k', 'family', 'id', 'maxOutput', 'name', 'provider', 'recommended', 'reasoning', 'code']).toContain(k); // S1-more: no upstream, tags or prices per token
  });

  it('sends zdr + pinned strict endpoints and no identifier; passes on only text and the end', async () => {
    sent = []; answer = ['Hello ', '[PERSON_1]', '.'];
    const r = await ask('Write to [PERSON_1]');
    expect(r.out).toBe('Hello [PERSON_1].');
    expect(r.fin).toEqual({ reason: 'stop' });
    const b = sent[0].body;
    expect(b.model).toBe('anthropic/claude-haiku-5.5');
    expect(b.provider).toEqual({ zdr: true, data_collection: 'deny', only: ['google-vertex/global', 'amazon-bedrock'], allow_fallbacks: false });
    expect(b.max_tokens).toBe(50);
    expect(b.user).toBeUndefined();
    // S1-terms: only the fixed attribution OpenRouter asked for, the same for everyone
    expect(Object.keys(sent[0].headers).sort()).toEqual(['HTTP-Referer', 'X-Title', 'authorization', 'content-type']);
    expect([sent[0].headers['HTTP-Referer'], sent[0].headers['X-Title']]).toEqual(['https://app.r0.computer', 'r0']);
    expect(svc.cap.state().spent).toBeCloseTo(0.0021);
    expect(logs.join('\n')).not.toContain('PERSON_1');
  });

  it('U-shieldthink: reasoning goes on as text only, nothing else of the provider chunk', async () => {
    sent = []; answer = ['done'];
    const r: any[] = [];
    const { shieldedChat: sc } = await import('../../attest/src/shieldedChat.ts');
    // a provider chunk with reasoning and extra fields; the gateway passes on only the text
    reasoningChunks = [{ id: 'gen-1', provider: 'Google', choices: [{ delta: { reasoning: 'think [PERSON_1]', reasoning_details: [{ type: 'x', signature: 'abc' }] } }] }];
    for await (const ev of sc(o, { model: 'shielded/anthropic/claude-haiku-5.5', messages: [{ role: 'user', content: 'x' }], maxTokens: 50, ticket: await ticket(), credits: () => getCredits(8) })) r.push(ev);
    reasoningChunks = [];
    expect(r[0]).toEqual({ reasoning: 'think [PERSON_1]' });
    expect(r.some((e) => e.delta === 'done')).toBe(true);
  });

  it('refuses direct requests, wrong credit counts and unknown models; a provider failure gives the credits back', async () => {
    expect((await f('/api/v1/shielded', { method: 'POST', body: '{}' })).status).toBe(403);
    await expect(shieldedChat(o, { model: 'shielded/anthropic/claude-haiku-5.5', messages: [{ role: 'user', content: 'x' }], ticket: await ticket(), credits: () => getCredits(1) }).next()).rejects.toMatchObject({ status: 402 });
    await expect(shieldedChat(o, { model: 'anthropic/claude-haiku-5.5', messages: [{ role: 'user', content: 'x' }], credits: () => getCredits(1) }).next()).rejects.toMatchObject({ status: 404 });
    status = 500;
    const toks: string[] = [], tk = await ticket();
    await expect(shieldedChat(o, { model: 'shielded/anthropic/claude-haiku-5.5', messages: [{ role: 'user', content: 'x' }], ticket: tk, credits: async () => { const t = await getCredits(8); toks.push(...t); return t; } }).next()).rejects.toMatchObject({ status: 502 });
    status = 200; answer = ['ok'];
    // the same credits and the same ticket work again: they were released
    const again = shieldedChat(o, { model: 'shielded/anthropic/claude-haiku-5.5', messages: [{ role: 'user', content: 'x' }], ticket: tk, credits: async () => toks });
    let out = ''; for await (const ev of again) if (ev.delta) out += ev.delta;
    expect(out).toBe('ok');
  });

  it('S1d part 2: no ticket, a credit as ticket, a ticket twice, a ticket as credit: refused, and nothing is used', async () => {
    const run = async (ticketArg: string | undefined, credits: () => Promise<string[]>) => { let out = ''; for await (const ev of shieldedChat(o, { model: 'shielded/anthropic/claude-haiku-5.5', messages: [{ role: 'user', content: 'x' }], ticket: ticketArg, credits })) if (ev.delta) out += ev.delta; return out; };
    const c8 = await getCredits(8);
    await expect(run(undefined, async () => c8)).rejects.toMatchObject({ status: 401, ticket: 'missing' });
    const [aCredit] = await getCredits(1);
    await expect(run(aCredit, async () => c8)).rejects.toMatchObject({ status: 401, ticket: 'refused' }); // a credit is not a ticket
    const tk = await ticket();
    await expect(run(tk, async () => [...(await tickets(7)), aCredit])).rejects.toMatchObject({ status: 402 }); // tickets are not credits
    answer = ['ok'];
    expect(await run(tk, async () => c8)).toBe('ok'); // both came back after the 402: the ticket and the eight credits work
    await expect(run(tk, async () => getCredits(8))).rejects.toMatchObject({ status: 401, ticket: 'refused' }); // spent
  });

  it('S1f: free (Verified) credits are refused, nothing is used; a Shielded credit is not a Verified one either; spent ids are answered for both keys', async () => {
    const run = async (credits: () => Promise<string[]>) => { let out = ''; for await (const ev of shieldedChat(o, { model: 'shielded/anthropic/claude-haiku-5.5', messages: [{ role: 'user', content: 'x' }], ticket: tk, credits })) if (ev.delta) out += ev.delta; return out; };
    const tk = await ticket();
    const free = await freeCredits(8);
    const before = sent.length;
    await expect(run(async () => free)).rejects.toMatchObject({ status: 402 });
    expect(sent.length).toBe(before); // nothing reached the provider
    // the free credits still work for a Verified model (they were not burned), checked through the spent route
    const ask = async (t: string) => (await f('/api/v1/credits/spent', { method: 'POST', body: JSON.stringify({ id: spentId(t) }) })).status;
    expect(await ask(free[0])).toBe(403); // relay only
    const { ohttpFetch, collectBody } = await import('../../attest/src/client.ts');
    const spent = async (t: string) => JSON.parse(new TextDecoder().decode(await collectBody(await ohttpFetch(o, 'POST', '/v1/credits/spent', [['content-type', 'application/json']], new TextEncoder().encode(JSON.stringify({ id: spentId(t) })))))).spent;
    expect(await spent(free[0])).toBe(false);
    answer = ['ok'];
    const bought = await getCredits(8);
    expect(await run(async () => bought)).toBe('ok'); // the same ticket works: it came back after the 402
    expect(await spent(bought[0])).toBe(true); // U-refund asks about Shielded credits too
  });

  it('stops at the daily cap; the credits are not used', async () => {
    answer = ['x'];
    let refused: any;
    for (let i = 0; i < 40 && !refused; i++) {
      const toks = await getCredits(8);
      try { for await (const _ of shieldedChat(o, { model: 'shielded/anthropic/claude-haiku-5.5', messages: [{ role: 'user', content: 'y' }], maxTokens: 4096, ticket: await ticket(), credits: async () => toks })) { /* drain */ } }
      catch (e) { refused = { e, toks }; }
    }
    expect(refused.e.status).toBe(503);
    expect(refused.e.message).toMatch(/limit for today/);
    expect(svc.cap.state().spent).toBeLessThanOrEqual(0.05);
  });

});

describe('S1d: demo stacks', () => {
  it('the simulated provider reports what reached it', async () => {
    const svc = new ShieldedService({ key: () => 'demo', creditUsd: 0.001, start: DEMO_SHIELDED_START, fetchImpl: demoShieldedFetch() });
    await svc.refresh();
    expect(svc.models().map((m) => m.id)).toEqual(['shielded/r0-demo/shielded-sim']);
    const r = await demoShieldedFetch()(CHAT_URL, { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: 'Mail [EMAIL_1] and a@example.com' }] }) });
    const t = (await r.text()).split('\n').filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6)).choices[0].delta.content ?? '').join('');
    expect(t).toContain('Placeholders I received: ([EMAIL_1]).');
    expect(t).toContain('I can see an e-mail address');
    expect(estimateUsd({ inPerTok: 1e-6, outPerTok: 4e-6 }, 1000, 100)).toBeCloseTo(0.0014);
  });
});
