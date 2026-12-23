// S1d part 2: the device side of invite tickets, against the real gateway code: a code is saved only when r0 accepts
// it, every Shielded message spends one ticket besides its credits, a refused message gives the ticket back, a message
// without an invite sends nothing and spends nothing.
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
const tickets = await import('../src/lib/shieldTickets.ts');
const credits = await import('../src/lib/credits.ts');
const { runShielded } = await import('../src/lib/shieldTurn.ts');
const { createApp } = await import('../../gateway/src/app.ts');
const { MockUpstream } = await import('../../gateway/src/upstream/mock.ts');
const { CreditIssuer } = await import('../../gateway/src/credits.ts');
const { ShieldedService, DEMO_SHIELDED_START, demoShieldedFetch } = await import('../../gateway/src/shielded.ts');
const { InviteBook } = await import('../../gateway/src/shieldedTickets.ts');
const { loadOrCreateGatewayKey } = await import('../../gateway/src/ohttpLayer.ts');
const { setLogSink } = await import('../../gateway/src/log.ts');
const { inProcessFetch } = await import('../../gateway/test/helpers.ts');
const { prepareToken, TICKET_ORIGIN, SHIELDED_CREDIT_ORIGIN } = await import('../../attest/src/credits.ts');
const { setRelayBusyWait } = await import('../../attest/src/client.ts');

let cfg: any, book: any, issuer: any, tIssuer: any;
/** S1f: bought Shielded credits, straight from their issuer */
const mint = async (n: number) => {
  const p = await Promise.all(Array.from({ length: n }, () => prepareToken(issuer.publicKeyBytes, SHIELDED_CREDIT_ORIGIN)));
  const s = await issuer.issue(p.map((x) => x.request));
  return Promise.all(p.map((x, i) => x.finalize(s[i])));
};
const chat = (text: string) => ({ id: 'ab', title: 'New chat', model: 'shielded/r0-demo/shielded-sim', createdAt: '2026-12-22T00:00:00.000Z', updatedAt: '2026-12-22T00:00:00.000Z', ttl: null, messages: [{ role: 'user' as const, content: text, at: '2026-12-22T00:00:00.000Z' }] });
const hooks = { onVerified() {}, onDelta() {} };
const inv = () => JSON.parse(store.get('shield-invite') ?? 'null');

beforeAll(async () => {
  setLogSink(() => {}); setRelayBusyWait(1);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-tk-'));
  issuer = await CreditIssuer.create({ origin: SHIELDED_CREDIT_ORIGIN });
  tIssuer = await CreditIssuer.create({ origin: TICKET_ORIGIN });
  book = new InviteBook(path.join(dir, 'inv.json'));
  const svc = new ShieldedService({ key: () => 'demo', creditUsd: 0.001, start: DEMO_SHIELDED_START, fetchImpl: demoShieldedFetch(), credits: issuer, tickets: { issuer: tIssuer, invites: book } });
  await svc.refresh();
  const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, relayLimitPerMin: 10000, maxBody: 1_500_000, shielded: svc } as any);
  const f = inProcessFetch(app.handle);
  cfg = await (await f('/api/config')).json();
  vi.stubGlobal('fetch', f);
});
beforeEach(() => store.clear());

describe('S1d part 2: invite tickets on the device', () => {
  it('without an invite: nothing is sent, no credit is taken', async () => {
    await credits.shielded.importTokens(cfg, await mint(5));
    const m = await runShielded(cfg, chat('hello'), cfg.shielded.models[0], hooks);
    expect(m.error).toBe(tickets.NO_INVITE);
    expect(await credits.shielded.balance(cfg)).toBe(5);
  });

  it('a wrong code is not saved; a known code brings a batch; each message spends one ticket besides its credits', async () => {
    await expect(tickets.setInvite(cfg, 'r0i-AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GG')).rejects.toThrow(/not known/);
    expect(inv()).toBeNull();
    await expect(tickets.setInvite(cfg, 'hello')).rejects.toThrow(/does not look like/);
    const code = book.add(30);
    expect(await tickets.setInvite(cfg, code.toLowerCase())).toBe(tickets.BATCH);
    expect(inv().pending).toBeUndefined();
    const m = cfg.shielded.models[0];
    await credits.shielded.importTokens(cfg, await mint(m.credits * 2));
    const a = await runShielded(cfg, chat('Mail a@example.com please'), m, hooks);
    expect(a.error).toBeUndefined();
    expect(a.content).toContain('a@example.com'); // put back on the device
    expect(await tickets.ticketCount(cfg)).toBe(tickets.BATCH - 1);
    expect(await credits.shielded.balance(cfg)).toBe(m.credits);
  });

  it('a refused message (not enough credits on the server side) gives the ticket back', async () => {
    const code = book.add(30);
    await tickets.setInvite(cfg, code);
    const m = cfg.shielded.models[0];
    // one credit short: the gateway answers 402 before using the ticket
    await credits.shielded.importTokens(cfg, await mint(m.credits));
    const short = { ...m, credits: m.credits - 1 };
    const r = await runShielded(cfg, chat('hi'), short, hooks);
    expect(r.error).toBeTruthy();
    expect(await tickets.ticketCount(cfg)).toBe(tickets.BATCH);
  });

  it('tickets run out: the next batch is asked for on the spot; at the daily limit the message says so and spends nothing', async () => {
    const code = book.add(tickets.BATCH + 1);
    await tickets.setInvite(cfg, code);
    const m = cfg.shielded.models[0];
    await credits.shielded.importTokens(cfg, await mint(m.credits * 13));
    for (let i = 0; i < tickets.BATCH + 1; i++) {
      // drop tickets fast without a message: take them as a send would
      if (i < tickets.BATCH) { await tickets.takeTicket(cfg); continue; }
      // 11th: the vault is empty, a new batch of 10 is over the limit of 11 -> limit
      const r = await runShielded(cfg, chat('hi'), m, hooks);
      expect(r.error?.startsWith(tickets.LIMIT + ' (00:00 UTC is ')).toBe(true);
    }
    expect(await credits.shielded.balance(cfg)).toBe(m.credits * 13);
    expect(inv().limitDay).toBe(new Date().toISOString().slice(0, 10));
    // removing the code
    await tickets.removeInvite();
    expect(await tickets.invite()).toBeUndefined();
  });

  it('a lost answer to a batch: the same blinded requests are sent again and not counted twice', async () => {
    const code = book.add(tickets.BATCH); // exactly one batch a day
    const real = globalThis.fetch;
    let n = 0;
    vi.stubGlobal('fetch', (async (u: any, i?: any) => { const r = await real(u, i); if (n++ === 0) { await r.arrayBuffer(); throw new TypeError('Failed to fetch'); } return r; }) as typeof fetch);
    try {
      store.set('shield-invite', JSON.stringify({ code, ticketKey: cfg.shielded.ticketKey, tokens: [] }));
      await expect(tickets.takeTicket(cfg)).rejects.toThrow(/No complete answer/);
      expect(inv().pending).toBeTruthy();
      expect(await tickets.takeTicket(cfg)).toBeTruthy(); // asked again with the same requests: within the day's 10
      expect(await tickets.ticketCount(cfg)).toBe(tickets.BATCH - 1);
    } finally { vi.stubGlobal('fetch', real); }
  });
});
