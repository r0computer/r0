// S1d part 2: Shielded invite tickets. Codes kept only as hashes, a daily limit per code, issuance through the relay
// only, a separate issuer whose tickets are not credits, and the same claim answered again without counting twice.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeAll } from 'vitest';
import { createHash } from 'node:crypto';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';
import { ShieldedService, ZDR_LIST } from '../src/shielded.ts';
import { InviteBook, codeHash, newCode, normalCode, MAX_BATCH } from '../src/shieldedTickets.ts';
import { inProcessFetch } from './helpers.ts';
import { prepareToken, TICKET_ORIGIN, ORIGIN_INFO } from '../../attest/src/credits.ts';
import { shieldedTickets } from '../../attest/src/shieldedChat.ts';
import { b64url, b64urlDecode } from '../../attest/src/bytes.ts';

const logs: string[] = [];
beforeAll(() => setLogSink((l) => logs.push(l)));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r0-inv-'));

describe('S1d part 2: invite codes', () => {
  it('a new code is random, grouped, and typed back in any case or spacing', () => {
    const a = newCode(), b = newCode();
    expect(a).toMatch(/^r0i-([A-Z2-7]{4}-){6}[A-Z2-7]{2}$/);
    expect(a).not.toBe(b);
    expect(codeHash(a)).toBe(codeHash(a.toLowerCase().replace(/-/g, ' ')));
    expect(normalCode('R0I-ab cd')).toBe('ABCD');
  });

  it('only the hash is on disk; limit per code per UTC day survives a restart; revoke', () => {
    const file = path.join(tmp(), 'inv.json');
    let now = Date.parse('2026-12-22T10:00:00Z');
    const book = new InviteBook(file, () => now);
    const code = book.add(5);
    expect(fs.readFileSync(file, 'utf8')).not.toContain(normalCode(code));
    expect(fs.readFileSync(file, 'utf8')).toContain(codeHash(code));
    expect(book.take(code, 3, 'c1')).toEqual({ left: 2, again: false });
    book.answeredOk(code, 'c1');
    expect(book.take(code, 3, 'c1')).toEqual({ left: 2, again: true }); // the same claim again: not counted
    expect(book.take(code, 3, 'c2')!.left).toBe(-1); // 3 + 3 > 5: nothing counted
    expect(new InviteBook(file, () => now).take(code, 2, 'c3')).toEqual({ left: 0, again: false }); // restart keeps 3
    now = Date.parse('2026-12-23T00:00:01Z');
    expect(book.take(code, 5, 'c4')!.left).toBe(0);
    expect(book.take('r0i-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AA', 1, 'x')).toBeUndefined();
    expect(book.revoke(codeHash(code).slice(0, 8))).toBe(1);
    expect(book.take(code, 1, 'c5')).toBeUndefined();
    expect(book.size()).toBe(0);
  });
});

describe('S1d part 2: tickets through the relay', () => {
  let f: typeof fetch, cfg: any, o: any, book: InviteBook, tIssuer: CreditIssuer, credIssuer: CreditIssuer;
  beforeAll(async () => {
    const dir = tmp();
    credIssuer = await CreditIssuer.create();
    // A request names its key by one byte (the last byte of SHA-256 of the key), checked before anything else. Two
    // random keys share that byte 1 time in 256; a credit request then reached the range check, which passes whenever
    // the credit key's modulus is the smaller one, and the test below failed (a deploy stopped on it, 2026-12-25).
    // Keep a ticket key with another byte, so a credit request is always refused at the first check.
    const keyByte = (i: CreditIssuer) => createHash('sha256').update(i.publicKeyBytes).digest()[31];
    do tIssuer = await CreditIssuer.create({ origin: TICKET_ORIGIN }); while (keyByte(tIssuer) === keyByte(credIssuer));
    book = new InviteBook(path.join(dir, 'inv.json'));
    const fake = (async (u: any) => String(u) === ZDR_LIST
      ? new Response(JSON.stringify({ data: [{ model_id: 'anthropic/claude-haiku-5.5', provider_name: 'P', tag: 't', safety_retention: false, status: 0, context_length: 1000, max_completion_tokens: 100, pricing: { prompt: '0.000001', completion: '0.000001' } }] }))
      : new Response('', { status: 500 })) as typeof fetch;
    const svc = new ShieldedService({ key: () => 'k', creditUsd: 0.001, fetchImpl: fake, dataDir: dir, tickets: { issuer: tIssuer, invites: book } });
    await svc.refresh();
    const app = createApp({ upstream: await MockUpstream.create(0), issuer: credIssuer, gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 5, relayLimitPerMin: 1000, maxBody: 100_000, shielded: svc });
    f = inProcessFetch(app.handle);
    cfg = await (await f('/api/config')).json();
    o = { relayUrl: '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: f };
  });
  const batch = async (n: number) => {
    const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(b64urlDecode(cfg.shielded.ticketKey), TICKET_ORIGIN)));
    return { pend, requests: pend.map((p) => b64url(p.request)) };
  };

  it('a known code gets blind-signed tickets that verify only as tickets; the code never reaches the log', async () => {
    const code = book.add(12);
    const { pend, requests } = await batch(10);
    const r = await shieldedTickets(o, code, requests);
    expect(r.status).toBe(200);
    expect(r.json.left).toBe(2);
    const toks = await Promise.all(pend.map((p, i) => p.finalize(b64urlDecode(r.json.responses[i]))));
    expect(cfg.shielded.ticketKey).not.toBe(cfg.issuerKey);
    expect((await credIssuer.redeem([toks[0]])).ok).toBe(false); // a ticket is not a credit
    expect((await tIssuer.redeem([toks[0]])).ok).toBe(true);
    expect((await tIssuer.redeem([toks[0]])).ok).toBe(false); // spent once
    // a lost answer: the same requests again are signed again and not counted
    const again = await shieldedTickets(o, code, requests);
    expect(again.status).toBe(200);
    expect(again.json.left).toBe(2);
    expect((await shieldedTickets(o, code, (await batch(3)).requests)).status).toBe(429); // 10 + 3 > 12
    expect((await shieldedTickets(o, code, (await batch(2)).requests)).json.left).toBe(0);
    expect(logs.join('\n')).not.toContain(normalCode(code));
  });

  it('unknown codes, direct requests, wrong batch sizes and credit requests are refused', async () => {
    const code = book.add(50);
    expect((await shieldedTickets(o, 'r0i-AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GG', (await batch(1)).requests)).status).toBe(403);
    expect((await shieldedTickets(o, 'short', (await batch(1)).requests)).status).toBe(403);
    expect((await f('/api/v1/shielded/tickets', { method: 'POST', body: JSON.stringify({ code, requests: (await batch(1)).requests }) })).status).toBe(403); // direct: only through the relay
    expect((await shieldedTickets(o, code, [])).status).toBe(400);
    expect((await shieldedTickets(o, code, (await batch(MAX_BATCH + 1)).requests)).status).toBe(400);
    // A request made for the credit key names another key (see beforeAll), so it is refused, and a refused one does
    // not use up the day.
    for (let i = 0; i < 5; i++) {
      const cred = await prepareToken(b64urlDecode(cfg.issuerKey), ORIGIN_INFO);
      expect((await shieldedTickets(o, code, [b64url(cred.request)])).status).toBe(400);
    }
    expect(book.take(code, 50, 'probe')!.left).toBe(0);
  });
});
