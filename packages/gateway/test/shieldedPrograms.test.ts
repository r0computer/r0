// S1-dev: Shielded for programs (SDK, local endpoint, r0 code). Program tickets from an invite code only (no credits, no
// trial), their own blind key and per-code count, their own daily cap inside the total one, one off switch, and a
// request rebuilt from fixed fields so a crafted body cannot reach any other model, option or route.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeAll } from 'vitest';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';
import { ShieldedService, ZDR_LIST, CHAT_URL, programRequest, cleanTools, toolCallDeltas, fromZdrList } from '../src/shielded.ts';
import { InviteBook } from '../src/shieldedTickets.ts';
import { inProcessFetch } from './helpers.ts';
import { prepareToken, TICKET_ORIGIN, SHIELDED_CREDIT_ORIGIN, PROGRAM_TICKET_ORIGIN } from '../../attest/src/credits.ts';
import { shieldedChat, shieldedTickets } from '../../attest/src/shieldedChat.ts';
import { ohttpFetch, collectBody } from '../../attest/src/client.ts';
import { b64url, b64urlDecode } from '../../attest/src/bytes.ts';

const ep = (model_id: string, tag: string, o: Record<string, unknown> = {}) => ({ model_id, provider_name: 'P', tag, safety_retention: false, status: 0, context_length: 200_000, max_completion_tokens: 64_000, pricing: { prompt: '0.000001', completion: '0.000004' }, ...o });
const LIST = { data: [ep('anthropic/claude-haiku-5.5', 'vertex', { supported_parameters: ['tools', 'max_tokens'] }), ep('openai/gpt-6-luna', 'azure', { provider_name: 'Azure' })] };
const HAIKU = 'shielded/anthropic/claude-haiku-5.5', LUNA = 'shielded/openai/gpt-6-luna';
const logs: string[] = [];
beforeAll(() => setLogSink((l) => logs.push(l)));

async function setup(o: { programs?: boolean; programCap?: number; cap?: number; cost?: number } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-shp-'));
  const sent: any[] = [];
  let reply: (b: any) => string = () => `data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { cost: o.cost ?? 0.001 } })}\n\ndata: [DONE]\n\n`;
  let status = 200;
  const fake = (async (url: any, init?: any) => {
    if (String(url) === ZDR_LIST) return new Response(JSON.stringify(LIST));
    expect(String(url)).toBe(CHAT_URL);
    const b = JSON.parse(init.body); sent.push({ headers: init.headers, body: b });
    if (status !== 200) return new Response('{}', { status });
    return new Response(reply(b), { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  const stop = path.join(dir, 'off');
  const tIssuer = await CreditIssuer.create({ origin: TICKET_ORIGIN }), pIssuer = await CreditIssuer.create({ origin: PROGRAM_TICKET_ORIGIN }), sIssuer = await CreditIssuer.create({ origin: SHIELDED_CREDIT_ORIGIN });
  const book = new InviteBook(path.join(dir, 'inv.json'));
  const svc = new ShieldedService({ key: () => 'test-key-not-real', creditUsd: 0.001, capUsd: o.cap ?? 5, dataDir: dir, fetchImpl: fake, credits: sIssuer, tickets: { issuer: tIssuer, invites: book },
    ...(o.programs === false ? {} : { programs: { tickets: pIssuer, capUsd: o.programCap ?? 2, off: () => fs.existsSync(stop) } }) });
  await svc.refresh();
  const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 200, relayLimitPerMin: 10_000, maxBody: 1_500_000, shielded: svc });
  const f = inProcessFetch(app.handle);
  const cfg = await (await f('/api/config')).json();
  const ohttp = { relayUrl: '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: f };
  /** program tickets through the route, as the SDK asks for them */
  const claim = async (code: string, n: number, key = cfg.shielded?.programs?.ticketKey ?? pIssuer.publicKeyB64) => {
    const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(b64urlDecode(key), PROGRAM_TICKET_ORIGIN)));
    const r = await shieldedTickets(ohttp, code, pend.map((p) => b64url(p.request)), true);
    if (r.status !== 200) return r;
    return { status: 200, tokens: await Promise.all(pend.map((p, i) => p.finalize(b64urlDecode(r.json.responses[i])))), left: r.json.left };
  };
  const appTickets = async (n: number) => { const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(tIssuer.publicKeyBytes, TICKET_ORIGIN))); const s = await tIssuer.issue(pend.map((p) => p.request)); return Promise.all(pend.map((p, i) => p.finalize(s[i]))); };
  /** a raw program request with any body (what a crafted client could send) */
  const raw = async (body: unknown, toks: string[], extra: [string, string][] = []) => {
    const r = await ohttpFetch(ohttp, 'POST', '/v1/shielded', [['x-r0-program', toks.join(',')], ...extra], new TextEncoder().encode(JSON.stringify(body)));
    return { status: r.status, text: new TextDecoder().decode(await collectBody(r)) };
  };
  const run = async (p: Parameters<typeof shieldedChat>[1]) => { const ev: any[] = []; for await (const e of shieldedChat(ohttp, p)) ev.push(e); return ev; };
  return { svc, f, cfg, ohttp, book, sent, claim, appTickets, raw, run, stop, setReply: (r: typeof reply) => { reply = r; }, setStatus: (s: number) => { status = s; } };
}

describe('S1-dev: closed unless switched on, one off switch', () => {
  it('without programs: no key in /config, tickets and messages refused with a plain reason', async () => {
    const s = await setup({ programs: false });
    expect(s.cfg.shielded.programs).toBeUndefined();
    const code = s.book.add();
    expect(await s.claim(code, 1, s.cfg.shielded.ticketKey)).toMatchObject({ status: 404, json: { program: 'closed' } });
    const r = await s.raw({ model: HAIKU, messages: [{ role: 'user', content: 'x' }] }, ['a']);
    expect(r.status).toBe(404); expect(r.text).toMatch(/not open to programs/);
    expect(s.sent.length).toBe(0);
  });

  it('the stop file closes tickets and messages at once, and opening again needs no restart', async () => {
    const s = await setup();
    const code = s.book.add();
    const got: any = await s.claim(code, 2);
    expect(got.status).toBe(200);
    fs.writeFileSync(s.stop, 'test');
    expect((await (await s.f('/api/config')).json()).shielded.programs).toBeUndefined();
    expect(await s.claim(code, 1)).toMatchObject({ status: 404 });
    await expect(s.run({ model: HAIKU, messages: [{ role: 'user', content: 'x' }], credits: async () => [], program: async () => [got.tokens[0]] })).rejects.toMatchObject({ status: 404, program: 'closed' });
    fs.rmSync(s.stop);
    const ev = await s.run({ model: HAIKU, messages: [{ role: 'user', content: 'x' }], credits: async () => [], program: async () => [got.tokens[0]] });
    expect(ev.map((e) => e.delta).join('')).toBe('ok'); // the ticket was not used while closed
  });
});

describe('S1-dev: program tickets', () => {
  it('own key in /config, apart from the other four; a per-code limit counted apart from the app tickets; 0 turns programs off for a code', async () => {
    const s = await setup();
    const k = s.cfg.shielded.programs.ticketKey;
    expect(new Set([k, s.cfg.shielded.ticketKey, s.cfg.shielded.creditKey, s.cfg.issuerKey]).size).toBe(4);
    const code = s.book.add(5); // 5 app tickets a day, the default 20 program tickets
    const a: any = await s.claim(code, 20);
    expect(a).toMatchObject({ status: 200, left: 0 });
    expect(await s.claim(code, 1)).toMatchObject({ status: 429, json: { invite: 'limit' } });
    // the app's count is untouched
    const { shieldedTickets: st } = await import('../../attest/src/shieldedChat.ts');
    const pend = await prepareToken(b64urlDecode(s.cfg.shielded.ticketKey), TICKET_ORIGIN);
    expect((await st(s.ohttp, code, [b64url(pend.request)])).status).toBe(200);
    // an invite with programPerDay 0
    const file = (s.book as any).file as string, b = JSON.parse(fs.readFileSync(file, 'utf8'));
    const c2 = s.book.add(); const b2 = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const h of Object.keys(b2)) if (!b[h]) b2[h].programPerDay = 0;
    fs.writeFileSync(file, JSON.stringify(b2)); fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
    expect(await s.claim(c2, 1)).toMatchObject({ status: 429 });
    expect(await s.claim('r0i-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AA', 1)).toMatchObject({ status: 403 });
  });

  it('pays only with program tickets: an app ticket, a Shielded credit or a trial header is refused, nothing reaches the provider', async () => {
    const s = await setup();
    const [appTicket] = await s.appTickets(1);
    const msg = { model: HAIKU, messages: [{ role: 'user', content: 'x' }] };
    expect((await s.raw(msg, [appTicket])).status).toBe(402); // not a program ticket
    const got: any = await s.claim(s.book.add(), 3);
    expect((await s.raw(msg, [got.tokens[0]], [['x-r0-credits', 'abc']])).status).toBe(400);
    expect((await s.raw(msg, [got.tokens[0]], [['x-r0-trial', 'abc']])).status).toBe(400);
    expect((await s.raw(msg, [got.tokens[0], got.tokens[1]])).status).toBe(402); // one 64 KiB piece needs one ticket
    expect(s.sent.length).toBe(0);
    // a program ticket does not pay an app message either
    await expect(s.run({ model: HAIKU, messages: [{ role: 'user', content: 'x' }], ticket: got.tokens[0], credits: async () => [] })).rejects.toMatchObject({ status: 402 });
    // and works once, then is spent
    expect((await s.run({ ...msg, credits: async () => [], program: async () => [got.tokens[0]] } as any)).some((e) => e.delta === 'ok')).toBe(true);
    expect((await s.raw(msg, [got.tokens[0]])).status).toBe(402);
  });

  it('one ticket per 64 KiB of request; more than 1 MiB is refused before anything is used', async () => {
    const s = await setup();
    const got: any = await s.claim(s.book.add(), 3);
    const big = 'a'.repeat(70 * 1024);
    let asked = 0;
    const ev = await s.run({ model: HAIKU, messages: [{ role: 'user', content: big }], credits: async () => [], program: async (n) => { asked = n; return got.tokens.slice(0, 2); } });
    expect(asked).toBeGreaterThan(64 * 1024);
    expect(ev.some((e) => e.delta === 'ok')).toBe(true);
    const r = await s.raw({ model: HAIKU, messages: [{ role: 'user', content: 'a'.repeat(1100 * 1024) }] }, ['x']);
    expect(r.status).toBe(413);
  });
});

describe('S1-dev: a crafted request reaches nothing else', () => {
  it('only the fixed fields go upstream: no provider override, route, other models, plugins, user or sampling options', async () => {
    const s = await setup();
    const got: any = await s.claim(s.book.add(), 1);
    const r = await s.raw({ model: HAIKU, messages: [{ role: 'user', content: 'hi', name: 'x', cache_control: { type: 'ephemeral' } }], max_tokens: 99,
      provider: { only: ['anthropic'], zdr: false, data_collection: 'allow' }, route: 'fallback', models: ['openai/gpt-6.1-sol'], transforms: ['middle-out'], plugins: [{ id: 'web' }],
      user: 'someone', temperature: 2, stream: false, usage: { include: false }, reasoning: { effort: 'high' }, api_key: 'sk-other', 'HTTP-Referer': 'https://x' }, got.tokens);
    expect(r.status).toBe(200);
    const b = s.sent[0].body;
    expect(Object.keys(b).sort()).toEqual(['max_tokens', 'messages', 'model', 'provider', 'stream', 'usage']);
    expect(b).toMatchObject({ model: 'anthropic/claude-haiku-5.5', max_tokens: 99, stream: true, usage: { include: true }, messages: [{ role: 'user', content: 'hi' }] });
    expect(b.provider).toEqual({ zdr: true, data_collection: 'deny', only: ['vertex'], allow_fallbacks: false });
    expect(Object.keys(s.sent[0].headers).sort()).toEqual(['HTTP-Referer', 'X-Title', 'authorization', 'content-type']);
    expect(s.sent[0].headers.authorization).toBe('Bearer test-key-not-real');
  });

  it('only listed models, by their Shielded name; images, unknown roles and bad tools are refused', async () => {
    const s = await setup();
    const got: any = await s.claim(s.book.add(), 8);
    const t = (i: number) => [got.tokens[i]];
    expect((await s.raw({ model: 'anthropic/claude-haiku-5.5', messages: [{ role: 'user', content: 'x' }] }, t(0))).status).toBe(404); // upstream id
    expect((await s.raw({ model: 'shielded/openai/gpt-6.1-sol', messages: [{ role: 'user', content: 'x' }] }, t(0))).status).toBe(404); // not listed
    expect((await s.raw({ model: 'deepseek-ai/DeepSeek-V4.1-Flash-1214', messages: [{ role: 'user', content: 'x' }] }, t(0))).status).toBe(404); // a Verified model
    expect((await s.raw({ model: HAIKU, messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:,' } }] }] }, t(0))).status).toBe(400);
    expect((await s.raw({ model: HAIKU, messages: [{ role: 'developer', content: 'x' }] }, t(0))).status).toBe(400);
    expect((await s.raw({ model: LUNA, messages: [{ role: 'user', content: 'x' }], tools: [{ type: 'function', function: { name: 'f' } }] }, t(0))).status).toBe(400); // this model takes no tools
    expect((await s.raw({ model: HAIKU, messages: [{ role: 'user', content: 'x' }], tools: [{ type: 'web_search' }] }, t(0))).status).toBe(400);
    expect((await s.raw({ model: HAIKU, messages: [{ role: 'user', content: 'x' }], tools: [{ type: 'function', function: { name: 'a b' } }] }, t(0))).status).toBe(400);
    expect((await s.raw({ model: HAIKU, messages: [{ role: 'user', content: 'x' }], tool_choice: 'auto' }, t(0))).status).toBe(400); // tool_choice without tools
    expect(s.sent.length).toBe(0);
    // every refusal left the ticket unused
    expect((await s.raw({ model: HAIKU, messages: [{ role: 'user', content: 'x' }] }, t(0))).status).toBe(200);
  });

  it('tools: function definitions, calls and results are rebuilt from their fixed fields; tool call pieces come back without provider fields', async () => {
    const s = await setup();
    const got: any = await s.claim(s.book.add(), 1);
    s.setReply(() => `data: ${JSON.stringify({ id: 'gen-1', provider: 'Google', choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read', arguments: '{"pa' }, extra: 1 }] } }] })}\n\n`
      + `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a"}' } }] } }] })}\n\n`
      + `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { cost: 0.001 } })}\n\ndata: [DONE]\n\n`);
    const ev = await s.run({ model: HAIKU, credits: async () => [], program: async () => got.tokens, toolChoice: 'auto',
      tools: [{ type: 'function', function: { name: 'read', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } }, strict: true, cache_control: {} } }],
      messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }, { role: 'assistant', content: null, tool_calls: [{ id: 'c0', type: 'function', function: { name: 'read', arguments: '{}' }, x: 1 }] }, { role: 'tool', tool_call_id: 'c0', content: 'file text', name: 'read' }] });
    const b = s.sent[0].body;
    expect(b.tools).toEqual([{ type: 'function', function: { name: 'read', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } } }]);
    expect(b.tool_choice).toBe('auto');
    expect(b.messages[2]).toEqual({ role: 'assistant', content: null, tool_calls: [{ id: 'c0', type: 'function', function: { name: 'read', arguments: '{}' } }] });
    expect(b.messages[3]).toEqual({ role: 'tool', tool_call_id: 'c0', content: 'file text' });
    const tc = ev.filter((e) => e.toolCalls).flatMap((e) => e.toolCalls);
    expect(tc).toEqual([{ index: 0, id: 'call_1', type: 'function', function: { name: 'read', arguments: '{"pa' } }, { index: 0, function: { arguments: 'th":"a"}' } }]);
    expect(ev[ev.length - 1]).toEqual({ finish: { reason: 'tool_calls' } });
  });

  it('helpers: programRequest, cleanTools and toolCallDeltas', () => {
    const [m] = fromZdrList(LIST, 0.001);
    expect(m.tools).toBe(true);
    expect(programRequest({ messages: [{ role: 'user', content: 'x' }], max_tokens: 10 ** 9 }, m)).toMatchObject({ maxTokens: m.maxOutput });
    expect(programRequest({ messages: [{ role: 'assistant', content: 'x' }] }, m)).toMatch(/messages/);
    expect(cleanTools(Array.from({ length: 65 }, () => ({ type: 'function', function: { name: 'a' } })))).toBeUndefined();
    expect(cleanTools([{ type: 'function', function: { name: 'a', parameters: [] } }])).toBeUndefined();
    expect(toolCallDeltas([{ index: 'x' }])).toBeUndefined();
  });
});

describe('S1-dev: caps', () => {
  it('programs stop at their own cap while the app still works; their spend counts in the total; a provider failure gives the tickets back', async () => {
    const s = await setup({ programCap: 0.05, cap: 1, cost: 0.01 });
    const code = s.book.add(50);
    const got: any = await s.claim(code, 20);
    let refused: any, used = 0;
    for (const tk of got.tokens) {
      try { await s.run({ model: HAIKU, messages: [{ role: 'user', content: 'y' }], maxTokens: 4096, credits: async () => [], program: async () => [tk] }); used++; } catch (e) { refused = { e, tk }; break; }
    }
    expect(refused.e.status).toBe(503); expect(refused.e.message).toMatch(/limit for programs today/);
    expect(s.svc.programCap.state().spent).toBeLessThanOrEqual(0.05);
    expect(s.svc.cap.state().spent).toBeCloseTo(s.svc.programCap.state().spent);
    expect(used).toBeGreaterThan(0);
    // an app message still goes (credits + app ticket)
    const [appTicket] = await s.appTickets(1);
    const pend = await Promise.all(Array.from({ length: s.cfg.shielded.models[0].credits }, () => prepareToken(b64urlDecode(s.cfg.shielded.creditKey), SHIELDED_CREDIT_ORIGIN)));
    const sig = await s.svc.credits()!.issue(pend.map((p) => p.request));
    const credits = await Promise.all(pend.map((p, i) => p.finalize(sig[i])));
    const ev = await s.run({ model: HAIKU, messages: [{ role: 'user', content: 'y' }], maxTokens: 50, ticket: appTicket, credits: async () => credits });
    expect(ev.some((e) => e.delta === 'ok')).toBe(true);
    // failure: the refused ticket was not used; with the provider down it comes back too
    const s2 = await setup();
    const g2: any = await s2.claim(s2.book.add(), 1);
    s2.setStatus(500);
    await expect(s2.run({ model: HAIKU, messages: [{ role: 'user', content: 'y' }], credits: async () => [], program: async () => g2.tokens })).rejects.toMatchObject({ status: 502 });
    expect(s2.svc.programCap.state()).toMatchObject({ spent: 0, reserved: 0 });
    s2.setStatus(200);
    expect((await s2.run({ model: HAIKU, messages: [{ role: 'user', content: 'y' }], credits: async () => [], program: async () => g2.tokens })).some((e) => e.delta === 'ok')).toBe(true);
  });

  it('the total cap stops programs too', async () => {
    const s = await setup({ programCap: 5, cap: 0.05, cost: 0.01 });
    const got: any = await s.claim(s.book.add(), 20);
    let refused: any;
    for (const tk of got.tokens) { try { await s.run({ model: HAIKU, messages: [{ role: 'user', content: 'y' }], maxTokens: 4096, credits: async () => [], program: async () => [tk] }); } catch (e) { refused = e; break; } }
    expect(refused.status).toBe(503); expect(refused.message).toMatch(/limit for today/);
    expect(s.svc.programCap.state().reserved).toBe(0);
  });
});
