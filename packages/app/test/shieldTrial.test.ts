// S1-trial: the device side of the free Shielded trial, against the real gateway code: today's tokens are asked for once
// (directly, at start), each message on a trial model spends one token and no ticket or credit, the answer is short,
// a model outside the trial sends nothing, used-up tokens say so, an invite takes precedence, a refused message keeps
// its token.
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const store = new Map<string, string>();
vi.mock('../src/lib/vault.ts', () => ({
  get: async (k: string) => (store.has(k) ? JSON.parse(store.get(k)!) : undefined),
  put: async (k: string, v: unknown) => { store.set(k, JSON.stringify(v)); },
  del: async (k: string) => { store.delete(k); },
}));
const trialLib = await import('../src/lib/shieldTrial.ts');
const credits = await import('../src/lib/credits.ts');
const { runShielded, setShieldedTransport } = await import('../src/lib/shieldTurn.ts');
const { createApp } = await import('../../gateway/src/app.ts');
const { MockUpstream } = await import('../../gateway/src/upstream/mock.ts');
const { CreditIssuer } = await import('../../gateway/src/credits.ts');
const { ShieldedService, DEMO_SHIELDED_START, demoShieldedFetch, ZDR_LIST } = await import('../../gateway/src/shielded.ts');
const { ShieldedTrial } = await import('../../gateway/src/shieldedTrial.ts');
const { InviteBook } = await import('../../gateway/src/shieldedTickets.ts');
const { loadOrCreateGatewayKey } = await import('../../gateway/src/ohttpLayer.ts');
const { setLogSink } = await import('../../gateway/src/log.ts');
const { inProcessFetch } = await import('../../gateway/test/helpers.ts');
const { TICKET_ORIGIN, SHIELDED_CREDIT_ORIGIN } = await import('../../attest/src/credits.ts');
const { SHIELDED_TRIAL_ORIGIN } = await import('../../attest/src/shieldedTrial.ts');
const { setRelayBusyWait } = await import('../../attest/src/client.ts');

let cfg: any, book: any, seen: any[] = [], fail = false;
const SIM = 'shielded/r0-demo/shielded-sim', DEAR = 'shielded/r0-demo/dear';
const chat = (text: string, model = SIM) => ({ id: 'ab', title: 'New chat', model, createdAt: '2026-12-22T00:00:00.000Z', updatedAt: '2026-12-22T00:00:00.000Z', ttl: null, messages: [{ role: 'user' as const, content: text, at: '2026-12-22T00:00:00.000Z' }] });
const hooks = { onVerified() {}, onDelta() {} };
const model = (id: string) => cfg.shielded.models.find((m: any) => m.id === id);

beforeAll(async () => {
  setLogSink(() => {}); setRelayBusyWait(1);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-tr-'));
  const demo = demoShieldedFetch();
  // the simulated provider, plus an expensive model that is not in the trial
  const sim = (async (url: any, init?: any) => {
    if (String(url) === ZDR_LIST) { const j = await (await demo(url, init)).json(); j.data.push({ ...j.data[0], model_id: 'r0-demo/dear', pricing: { prompt: '0.00001', completion: '0.00004' } }); return new Response(JSON.stringify(j)); }
    seen.push(JSON.parse(init.body));
    if (fail) return new Response('{}', { status: 500 });
    return demo(url, init);
  }) as typeof fetch;
  const svc = new ShieldedService({ key: () => 'demo', creditUsd: 0.001, start: [...DEMO_SHIELDED_START, { id: 'r0-demo/dear', name: 'Dear', family: 'Demo' }], fetchImpl: sim, credits: await CreditIssuer.create({ origin: SHIELDED_CREDIT_ORIGIN }),
    tickets: { issuer: await CreditIssuer.create({ origin: TICKET_ORIGIN }), invites: (book = new InviteBook(path.join(dir, 'inv.json'))) }, trial: new ShieldedTrial(await CreditIssuer.create({ origin: SHIELDED_TRIAL_ORIGIN })) });
  await svc.refresh();
  const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, relayLimitPerMin: 10000, maxBody: 1_500_000, shielded: svc } as any);
  cfg = await (await inProcessFetch(app.handle)('/api/config')).json();
  let ip = 0;
  vi.stubGlobal('fetch', ((u: any, i: any) => inProcessFetch(app.handle, `198.51.100.${++ip % 250}`)(u, i)) as typeof fetch); // a fresh address per call, so each test gets its own day's count
});
beforeEach(() => { store.clear(); seen = []; fail = false; setShieldedTransport(undefined); });

describe('S1-trial on the device', () => {
  it('config: the trial lists only the cheap model', () => {
    expect(cfg.shielded.trial.models).toEqual([SIM]);
    expect(trialLib.trialOpen(cfg)).toBe(true);
  });

  it('claims 5 tokens once a day; a message spends one token, no ticket, no credit, short answer, values restored', async () => {
    expect(await trialLib.claimTrial(cfg)).toBe(5);
    expect(await trialLib.claimTrial(cfg)).toBe(0); // once a day
    const m = await runShielded(cfg, chat('Write to anna@example.org please'), model(SIM), hooks);
    expect(m.error).toBeUndefined();
    expect(m.content).toContain('I see no e-mail address'); // what reached the provider
    expect(m.content).toContain('Reply to anna@example.org.'); // restored on the device
    expect(JSON.stringify(seen[0])).toContain('[EMAIL_1]');
    expect(seen[0].max_tokens).toBeLessThanOrEqual(800);
    expect(JSON.stringify(seen[0])).not.toContain('anna@example.org');
    expect(await trialLib.trialCount(cfg)).toBe(4);
    expect(await credits.shielded.balance(cfg)).toBe(0);
  });

  it('a model outside the trial sends nothing and keeps the tokens; used up says so', async () => {
    await trialLib.claimTrial(cfg);
    const m = await runShielded(cfg, chat('hi', DEAR), model(DEAR), hooks);
    expect(m.error).toBe(trialLib.NOT_IN_TRIAL);
    expect(seen.length).toBe(0);
    for (let i = 0; i < 5; i++) expect((await runShielded(cfg, chat('hi'), model(SIM), hooks)).error).toBeUndefined();
    expect((await runShielded(cfg, chat('hi'), model(SIM), hooks)).error?.startsWith(trialLib.TRIAL_USED_UP + ' (00:00 UTC is ')).toBe(true);
    expect(seen.length).toBe(5);
  });

  it('a provider failure gives the token back', async () => {
    await trialLib.claimTrial(cfg);
    fail = true;
    expect((await runShielded(cfg, chat('hi'), model(SIM), hooks)).error).toBeTruthy();
    expect(await trialLib.trialCount(cfg)).toBe(5);
  });

  it('with an invite the invite path is used (ticket + credits), not the trial', async () => {
    await trialLib.claimTrial(cfg);
    store.set('shield-invite', JSON.stringify({ code: 'r0i-AAAA-AAAA-AAAA-AAAA-AAAA', ticketKey: cfg.shielded.ticketKey, tokens: [] }));
    let used: any;
    setShieldedTransport((_c, a) => { used = a; return (async function* () { yield { delta: 'x' }; })(); });
    await runShielded(cfg, chat('hi', DEAR), model(DEAR), hooks); // a code not known to the gateway: the ticket fetch fails
    expect(used).toBeUndefined();
    expect(await trialLib.trialCount(cfg)).toBe(5);
  });

  it('a third-party relay that refuses the trial: its reason is shown on send, nothing sent, not asked again today', async () => {
    const real = globalThis.fetch;
    let asked = 0;
    for (const [status, body, want] of [
      [403, { error: 'The free Shielded trial is given out by r0 per IP address, so it is not available through a third-party relay. Try it on app.r0.computer.' }, /third-party relay\. Try it on app\.r0\.computer\. Nothing was sent\.$/],
      [404, { error: 'not found' }, new RegExp('^' + trialLib.TRIAL_NOT_HERE.replace(/[.()]/g, '\\$&') + ' Nothing was sent\\.$')], // a relay from before the fix
    ] as const) {
      store.clear(); seen = []; asked = 0;
      vi.stubGlobal('fetch', (async (u: any, i: any) => String(u).endsWith('/credits/shielded-trial') ? (asked++, new Response(JSON.stringify(body), { status })) : real(u, i)) as typeof fetch);
      try {
        expect(await trialLib.claimTrial(cfg)).toBe(0);
        expect(await trialLib.claimTrial(cfg)).toBe(0);
        expect(asked).toBe(1); // once a day, like an answered claim
        const m = await runShielded(cfg, chat('hi'), model(SIM), hooks);
        expect(m.error).toMatch(want);
        expect(m.error).not.toContain('used up');
        expect(seen.length).toBe(0);
      } finally { vi.stubGlobal('fetch', real); }
    }
  });
});
