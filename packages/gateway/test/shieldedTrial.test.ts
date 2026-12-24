// S1-trial: the public free Shielded trial (built, switched off in production until the owner writes "S1 PUBLIC").
// Trial tokens: direct only, 5 per IP per UTC day, their own blind key; one pays for one message on a cheap or
// mid-priced model with a short answer; refused everywhere else; the shared daily cap still holds; daily owner line.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeAll } from 'vitest';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { ShieldedService, SpendCap, ZDR_LIST, appendDayLine, DAILY_HEADING, growthWarning } from '../src/shielded.ts';
import { ShieldedTrial } from '../src/shieldedTrial.ts';
import { InviteBook } from '../src/shieldedTickets.ts';
import { inProcessFetch } from './helpers.ts';
import { prepareToken, TICKET_ORIGIN, SHIELDED_CREDIT_ORIGIN, ORIGIN_INFO } from '../../attest/src/credits.ts';
import { SHIELDED_TRIAL_ORIGIN, TRIAL_MAX_OUTPUT } from '../../attest/src/shieldedTrial.ts';
import { shieldedChat } from '../../attest/src/shieldedChat.ts';
import { b64url, b64urlDecode } from '../../attest/src/bytes.ts';

const ep = (model_id: string, prompt: string, completion: string) => ({ model_id, provider_name: 'P', tag: 't', safety_retention: false, status: 0, context_length: 200_000, max_completion_tokens: 64_000, pricing: { prompt, completion } });
// haiku: 4000*1e-7 + 1000*5e-7 = 0.0009 USD -> 1 credit (in the trial); opus: 4000*4e-6 + 1000*2e-5 = 0.036 -> 36 credits (not)
const LIST = { data: [ep('anthropic/claude-haiku-5.5', '0.0000001', '0.0000005'), ep('anthropic/claude-opus-5.5', '0.000004', '0.00002')] };
const HAIKU = 'shielded/anthropic/claude-haiku-5.5', OPUS = 'shielded/anthropic/claude-opus-5.5';

describe('S1-trial', () => {
  let f: typeof fetch, cfg: any, o: any, sent: any[] = [], svc: ShieldedService, trial: ShieldedTrial, dir: string, sIssuer: CreditIssuer, tIssuer: CreditIssuer;
  const fake = (async (url: any, init?: any) => {
    if (String(url) === ZDR_LIST) return new Response(JSON.stringify(LIST));
    sent.push(JSON.parse(init.body));
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'hi' } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { cost: 0.001 } })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  const ask = (ip: string, n: number) => (async () => {
    const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(b64urlDecode(cfg.shielded.trial.key), SHIELDED_TRIAL_ORIGIN)));
    const ff = inProcessFetch(app.handle, ip);
    const r = await ff('/api/credits/shielded-trial', { method: 'POST', body: JSON.stringify({ requests: pend.map((p) => b64url(p.request)) }) });
    const j = await r.json();
    return { status: r.status, j, tokens: r.status === 200 ? await Promise.all(pend.map((p, i) => p.finalize(b64urlDecode(j.responses[i])))) : [] };
  })();
  const send = async (model: string, trialTok: string, extra: Record<string, unknown> = {}) => {
    let out = ''; for await (const ev of shieldedChat(o, { model, messages: [{ role: 'user', content: 'x' }], trial: trialTok, credits: async () => [], ...extra })) if (ev.delta) out += ev.delta; return out;
  };
  let app: any;
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-trial-'));
    trial = new ShieldedTrial(await CreditIssuer.create({ origin: SHIELDED_TRIAL_ORIGIN }));
    tIssuer = await CreditIssuer.create({ origin: TICKET_ORIGIN });
    sIssuer = await CreditIssuer.create({ origin: SHIELDED_CREDIT_ORIGIN });
    svc = new ShieldedService({ key: () => 'k', creditUsd: 0.001, capUsd: 0.02, dataDir: dir, fetchImpl: fake, credits: sIssuer, tickets: { issuer: tIssuer, invites: new InviteBook(path.join(dir, 'inv.json')) }, trial });
    await svc.refresh();
    app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 5, relayLimitPerMin: 1000, maxBody: 1_500_000, shielded: svc });
    f = inProcessFetch(app.handle);
    cfg = await (await f('/api/config')).json();
    o = { relayUrl: '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: f };
  });

  it('/config names the trial: its own key, 5 a day, short answers, cheap models only', () => {
    expect(cfg.shielded.trial).toEqual({ key: trial.issuer.publicKeyB64, perDay: 5, maxOutput: TRIAL_MAX_OUTPUT, models: [HAIKU] });
    expect(new Set([cfg.issuerKey, cfg.shielded.ticketKey, cfg.shielded.creditKey, cfg.shielded.trial.key]).size).toBe(4);
  });

  it('5 tokens per IP per day, direct only; a lost answer asked again is not counted twice', async () => {
    const a = await ask('198.51.100.1', 3);
    expect(a.status).toBe(200); expect(a.j.remaining).toBe(2);
    expect((await ask('198.51.100.1', 3)).status).toBe(429);
    const b = await ask('198.51.100.1', 2);
    expect(b.status).toBe(200); expect(b.j.remaining).toBe(0);
    const again = await inProcessFetch(app.handle, '198.51.100.1')('/api/credits/shielded-trial', { method: 'POST', body: JSON.stringify({ requests: [b64url((await prepareToken(trial.issuer.publicKeyBytes, SHIELDED_TRIAL_ORIGIN)).request)] }) });
    expect(again.status).toBe(429);
    expect((await again.json()).error).toMatch(/^Today.s free Shielded messages are used up\. They are counted per network address.*They reset at 00:00 UTC/);
    expect((await ask('198.51.100.2', 5)).status).toBe(200); // another address, its own count
    expect((await ask('198.51.100.3', 6)).status).toBe(400); // more than a day's worth at once
    // through the relay the IP is unknown: refused
    const { ohttpFetch, collectBody } = await import('../../attest/src/client.ts');
    const r = await ohttpFetch(o, 'POST', '/credits/shielded-trial', [['content-type', 'application/json']], new TextEncoder().encode(JSON.stringify({ requests: ['x'] })));
    expect(r.status).toBe(400); await collectBody(r);
  });

  it('SA-memsoak: counted per IPv6 /64, and a junk request does not use up the address', async () => {
    expect((await ask('2001:db8:7:7::1', 5)).status).toBe(200);
    expect((await ask('2001:db8:7:7:ffff:1:2:3', 1)).status).toBe(429); // same /64, another address
    expect((await ask('2001:db8:7:8::1', 1)).status).toBe(200); // another /64
    const junk = await inProcessFetch(app.handle, '198.51.100.8')('/api/credits/shielded-trial', { method: 'POST', body: JSON.stringify({ requests: ['a', 'b', 'c', 'd', 'e'] }) });
    expect(junk.status).toBe(400);
    expect((await ask('198.51.100.8', 5)).status).toBe(200);
  });

  it('one token pays for one message on a trial model, the answer is capped at 800 tokens, a token works once', async () => {
    const { tokens } = await ask('198.51.100.4', 2);
    sent = [];
    expect(await send(HAIKU, tokens[0], { maxTokens: 4000 })).toBe('hi');
    expect(sent[0].max_tokens).toBe(TRIAL_MAX_OUTPUT);
    expect(sent[0].provider.zdr).toBe(true);
    await expect(send(HAIKU, tokens[0])).rejects.toMatchObject({ status: 402, trial: 'refused' });
    expect(svc.cap.state().trial).toBe(1);
  });

  it('refused: expensive model, a Verified credit, a bought Shielded credit or a ticket as trial token, a trial token as credit, mixing', async () => {
    const { tokens } = await ask('198.51.100.5', 2);
    const before = sent.length;
    await expect(send(OPUS, tokens[0])).rejects.toMatchObject({ status: 403, trial: 'model' });
    const verified = await (async () => { const p = await prepareToken(b64urlDecode(cfg.issuerKey), ORIGIN_INFO); const j = await (await f('/api/credits/free', { method: 'POST', body: JSON.stringify({ requests: [b64url(p.request)] }) })).json(); return p.finalize(b64urlDecode(j.responses[0])); })();
    await expect(send(HAIKU, verified)).rejects.toMatchObject({ status: 402 });
    const mint = async (iss: CreditIssuer, origin: string[]) => { const p = await prepareToken(iss.publicKeyBytes, origin); return p.finalize((await iss.issue([p.request]))[0]); };
    await expect(send(HAIKU, await mint(sIssuer, SHIELDED_CREDIT_ORIGIN))).rejects.toMatchObject({ status: 402 });
    await expect(send(HAIKU, await mint(tIssuer, TICKET_ORIGIN))).rejects.toMatchObject({ status: 402 });
    // a trial token is not a Shielded credit (invited path): refused, nothing reaches the provider
    await expect((async () => { for await (const _ of shieldedChat(o, { model: HAIKU, messages: [{ role: 'user', content: 'x' }], ticket: await mint(tIssuer, TICKET_ORIGIN), credits: async () => [tokens[1]] })) { /* */ } })()).rejects.toMatchObject({ status: 402 });
    expect(sent.length).toBe(before);
    // the refused trial token still works afterwards (it was not burned by the expensive-model refusal)
    expect(await send(HAIKU, tokens[0])).toBe('hi');
  });

  it('the shared daily cap stops trial messages too; the token is not used', async () => {
    const { tokens } = await ask('198.51.100.6', 5);
    let refused: any;
    for (const t of tokens) { try { await send(HAIKU, t); } catch (e) { refused = { e, t }; break; } }
    // fill the cap directly if five cheap messages did not reach it
    if (!refused) { const st = svc.cap.state(); expect(svc.cap.reserve(st.cap - st.spent - st.reserved - 1e-6)).toBe(true); const more = await ask('198.51.100.7', 1); try { await send(HAIKU, more.tokens[0]); } catch (e) { refused = { e, t: more.tokens[0] }; } }
    expect(refused.e.status).toBe(503);
    expect(refused.e.message).toMatch(/trial message was not used/);
  });

  it('S1-open: the owner\'s stop file closes the trial at once and removing it opens it again', async () => {
    let closed = false;
    const sw = new ShieldedService({ key: () => 'k', creditUsd: 0.001, dataDir: dir, fetchImpl: fake, credits: sIssuer, tickets: { issuer: tIssuer, invites: new InviteBook(path.join(dir, 'inv3.json')) }, trial, trialOff: () => closed });
    await sw.refresh();
    const a3 = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 5, relayLimitPerMin: 1000, maxBody: 1_500_000, shielded: sw });
    const f3 = inProcessFetch(a3.handle);
    expect((await (await f3('/api/config')).json()).shielded.trial.perDay).toBe(5);
    closed = true;
    expect((await (await f3('/api/config')).json()).shielded.trial).toBeUndefined();
    expect((await f3('/api/credits/shielded-trial', { method: 'POST', body: '{"requests":["x"]}' })).status).toBe(404);
    const c3 = await (await f3('/api/config')).json(), o3 = { relayUrl: '/api/relay', gatewayKeyConfig: c3.gatewayKeyConfig, gatewayKeyConfigs: c3.gatewayKeyConfigs, fetchImpl: f3 };
    await expect((async () => { for await (const _ of shieldedChat(o3, { model: HAIKU, messages: [{ role: 'user', content: 'x' }], trial: 'abc', credits: async () => [] })) { /* */ } })()).rejects.toMatchObject({ status: 404 });
    closed = false;
    expect((await (await f3('/api/config')).json()).shielded.trial.perDay).toBe(5);
  });

  it('off: no trial in /config, the route answers 404, a trial header gets 404', async () => {
    const off = new ShieldedService({ key: () => 'k', creditUsd: 0.001, dataDir: dir, fetchImpl: fake, credits: sIssuer, tickets: { issuer: tIssuer, invites: new InviteBook(path.join(dir, 'inv2.json')) } });
    await off.refresh();
    const a2 = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 5, relayLimitPerMin: 1000, maxBody: 1_500_000, shielded: off });
    const f2 = inProcessFetch(a2.handle);
    const c2 = await (await f2('/api/config')).json();
    expect(c2.shielded.models.length).toBe(2);
    expect(c2.shielded.trial).toBeUndefined();
    expect((await f2('/api/credits/shielded-trial', { method: 'POST', body: '{"requests":["x"]}' })).status).toBe(404);
    const o2 = { relayUrl: '/api/relay', gatewayKeyConfig: c2.gatewayKeyConfig, gatewayKeyConfigs: c2.gatewayKeyConfigs, fetchImpl: f2 };
    await expect((async () => { for await (const _ of shieldedChat(o2, { model: HAIKU, messages: [{ role: 'user', content: 'x' }], trial: 'abc', credits: async () => [] })) { /* */ } })()).rejects.toMatchObject({ status: 404 });
  });
});

describe('S1-trial: the owner\'s daily line', () => {
  it('counts invited and trial messages, writes one line per finished day, once, also across restarts', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-day-'));
    const file = path.join(d, 'spend.json'), todo = path.join(d, 'OWNER_TODO.md');
    fs.writeFileSync(todo, '# For the owner\n\nstuff\n');
    let now = Date.parse('2026-12-22T22:00:00Z');
    const mk = () => new SpendCap(file, 5, () => now, (t) => appendDayLine(todo, t));
    const c = mk();
    c.reserve(0.01); c.settle(0.01, 0.004, { trial: false });
    c.reserve(0.01); c.settle(0.01, 0.002, { trial: true });
    c.reserve(0.01); c.settle(0.01, 0); // refused before the provider: not a message
    expect(mk().state()).toMatchObject({ messages: 2, trial: 1 }); // a restart keeps the counts
    now = Date.parse('2026-12-23T00:10:00Z');
    expect(c.state()).toMatchObject({ day: '2026-12-23', messages: 0, spent: 0 });
    mk().state(); // a second process rolling the same day does not write it twice
    const t = fs.readFileSync(todo, 'utf8');
    expect(t).toContain(`stuff\n\n${DAILY_HEADING}\n\n- 2026-12-22: Shielded 2 messages (1 invited, 1 trial), 0.006 USD upstream of the 5 USD daily cap\n`);
    expect(t.split('- 2026-12-22: Shielded').length).toBe(2);
    now = Date.parse('2026-12-24T00:10:00Z');
    c.state(); // a day without messages writes nothing
    expect(fs.readFileSync(todo, 'utf8')).toBe(t);
  });
  it('S1-terms: a day with 10 times the messages of the week before gets a warning line, once', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-grow-'));
    const todo = path.join(d, 'OWNER_TODO.md');
    const day = (n: number, messages: number) => ({ day: `2026-12-${String(n).padStart(2, '0')}`, spent: 0.1, messages, trial: 0, cap: 5 });
    for (const [n, m] of [[10, 30], [11, 50], [12, 40]] as const) appendDayLine(todo, day(n, m));
    expect(fs.readFileSync(todo, 'utf8')).not.toContain('WARNING');
    appendDayLine(todo, day(13, 399)); // average 40: 10 times is 400
    expect(fs.readFileSync(todo, 'utf8')).not.toContain('WARNING');
    appendDayLine(todo, day(14, 1300)); // average of 30, 50, 40, 399 = 129.75: 1300 is just over 10 times
    const t = fs.readFileSync(todo, 'utf8');
    expect(t).toContain('- 2026-12-14: Shielded 1300 messages');
    expect(t).toContain('- WARNING 2026-12-14: Shielded volume 1300 messages, 10 times the average of the 4 days before (129.8). OpenRouter asked to be told before very high volume');
    appendDayLine(todo, day(14, 1300)); // the same day again (a second process) writes nothing
    expect(fs.readFileSync(todo, 'utf8')).toBe(t);
    // a quiet week: the floor of 10 messages keeps 1 -> 12 from counting as growth; the first day has nothing to compare
    expect(growthWarning('- 2026-12-01: Shielded 1 message (0 invited, 1 trial)\n', day(2, 12))).toBeUndefined();
    expect(growthWarning('', day(2, 5000))).toBeUndefined();
    expect(growthWarning('- 2026-12-01: Shielded 1 message (0 invited, 1 trial)\n', day(2, 100))).toMatch(/^- WARNING 2026-12-02: Shielded volume 100 messages, 100 times/);
    // only the 7 days before count
    const week = Array.from({ length: 8 }, (_, i) => `- 2026-12-0${i + 1}: Shielded ${i === 0 ? 10000 : 20} messages (x)\n`).join('');
    expect(growthWarning(week, day(9, 200))).toMatch(/average of the 7 days before \(20\.0\)/);
  });
});
