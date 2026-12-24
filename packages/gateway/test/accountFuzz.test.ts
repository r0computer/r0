// SA-acctfuzz: fuzzing the parts of the gateway that count things: the x402 authorization check, credit codes,
// Shielded invite tickets and sync mailboxes. Beyond "never throws", each part keeps its books right under random
// input: an accepted authorization pays exactly the pack to r0 inside the time window; a code or invite never gives
// more than it holds and a refused request counts nothing; a mailbox never answers without its auth secret and a
// pull returns exactly what was pushed.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { authorizationError, AUTH_SLACK_SECONDS } from '../src/x402.ts';
import { CodeBook, codeRoute } from '../src/creditCodes.ts';
import { InviteBook, handleTickets } from '../src/shieldedTickets.ts';
import { SyncStore } from '../src/syncStore.ts';
import { CreditIssuer } from '../src/credits.ts';
import { RateLimiter } from '../src/ratelimit.ts';
import { setLogSink } from '../src/log.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { b64url } from '../../attest/src/bytes.ts';
import type { Req, Res } from '../src/types.ts';

const ITERS = Number(process.env.FUZZ_ITERS ?? 400);
const SEED = Number(process.env.FUZZ_SEED ?? 20261224);
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T,>(a: T[]) => a[int(a.length)];
  const hex = (n: number) => Array.from({ length: n }, () => '0123456789abcdef'[int(16)]).join('');
  return { next, int, pick, hex };
}
setLogSink(() => {});
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r0-acctfuzz-'));
const req = (p: string, body: unknown, via: 'ohttp' | 'direct' = 'ohttp'): Req => ({ method: 'POST', path: p, query: new URLSearchParams(), headers: {},
  body: body instanceof Uint8Array ? body : new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body)), via } as Req);
const parsed = (b: unknown): any => (typeof b === 'string' ? JSON.parse(b) : b);
const weird = (): unknown[] => [undefined, null, '', 0, -1, 1.5, NaN, Infinity, '1e3', ' 100', '0x64', '-100', '١٠٠', 'x'.repeat(5000), '9'.repeat(79), [], {}, { toString: 1 }, true];

describe(`accounting fuzz (seed ${SEED}, ${ITERS} rounds each)`, () => {
  it('x402 authorization: never throws; whatever it accepts pays exactly this pack to r0 inside the time window', () => {
    const r = rng(SEED), payTo = '0x' + '11'.repeat(20), amount = '100000', now = Date.parse('2026-12-24T06:00:00Z'), s = Math.floor(now / 1000);
    const good = () => ({ from: '0x' + r.hex(40), to: payTo, value: amount, nonce: '0x' + r.hex(64), validAfter: String(s - 10), validBefore: String(s + 300) });
    let accepted = 0;
    for (let i = 0; i < ITERS * 25; i++) {
      const a: any = r.next() < 0.1 ? r.pick([...weird(), 10n]) : good();
      if (a && typeof a === 'object' && !Array.isArray(a)) {
        const n = r.int(3);
        for (let k = 0; k < n; k++) {
          const f = r.pick(['from', 'to', 'value', 'nonce', 'validAfter', 'validBefore']);
          a[f] = r.pick([...weird(), payTo.toUpperCase().replace('0X', '0x'), '0x' + r.hex(40), '0x' + r.hex(64), String(s + r.int(2000) - 1000), String(s + 300 + AUTH_SLACK_SECONDS + r.int(3)), amount, Number(amount), '0' + amount]);
        }
      }
      let why: string | undefined;
      expect(() => { why = authorizationError(a, { amount, payTo, maxTimeoutSeconds: 300 }, now); }).not.toThrow();
      if (why !== undefined) continue;
      accepted++;
      expect(a.to.toLowerCase()).toBe(payTo);
      expect(BigInt(a.value)).toBe(BigInt(amount));
      expect(/^0x[0-9a-fA-F]{40}$/.test(a.from) && /^0x[0-9a-fA-F]{64}$/.test(a.nonce)).toBe(true);
      expect(BigInt(a.validAfter) <= BigInt(s + 5)).toBe(true);
      expect(BigInt(a.validBefore) > BigInt(s + 5) && BigInt(a.validBefore) <= BigInt(s + 300 + AUTH_SLACK_SECONDS)).toBe(true);
    }
    expect(accepted).toBeGreaterThan(ITERS); // the fuzzer did reach the accepting path
  });

  let issuer: CreditIssuer, pool: string[];
  beforeAll(async () => {
    issuer = await CreditIssuer.create();
    pool = await Promise.all(Array.from({ length: 12 }, async () => b64url((await prepareToken(issuer.publicKeyBytes)).request)));
  });
  const body = (r: ReturnType<typeof rng>, code: string, wanted: number) => r.pick<() => unknown>([
    () => ({ code, requests: Array.from({ length: wanted }, () => r.pick(pool)) }), // right shape (maybe a replayed claim)
    () => ({ code, requests: Array.from({ length: r.int(6) }, () => r.pick(pool)) }), // wrong count
    () => ({ code, requests: Array.from({ length: wanted }, () => r.pick(['', 'AAAA', 'not b64!', 'x'.repeat(999)])) }), // bad blinded requests
    () => ({ code: r.pick(weird()), requests: [r.pick(pool)] }),
    () => ({ code, requests: r.pick(weird()) }),
    () => r.pick(['{', 'null', '[]', '{"__proto__":{"code":"x"}}', JSON.stringify({ code: code.toLowerCase().replace(/-/g, ' '), requests: [pool[0]] })]),
    () => new Uint8Array(r.int(700_000)),
  ])();

  it('credit codes: never a 500; 200 answers never exceed the uses; a refused request counts nothing', async () => {
    const r = rng(SEED + 1), dir = tmp(), book = new CodeBook(path.join(dir, 'codes.json'));
    const codes = Array.from({ length: 4 }, (_, k) => ({ code: book.add({ credits: k + 1, uses: 1 + (k % 3) }), credits: k + 1, uses: 1 + (k % 3), claims: new Set<string>() }));
    const route = codeRoute(book, issuer, new RateLimiter(1_000_000, 60_000));
    for (let i = 0; i < ITERS; i++) {
      const c = r.pick(codes), b = body(r, c.code, c.credits), via = r.next() < 0.1 ? 'direct' : 'ohttp';
      const before = book.list().reduce((n, x) => n + x.used, 0);
      const res = (await route(req('/credits/code', b, via))) as Res & { body: any };
      expect([200, 400, 403, 410, 413, 429]).toContain(res.status);
      const after = book.list().reduce((n, x) => n + x.used, 0);
      if (res.status === 200) {
        expect(res.body.responses).toHaveLength(c.credits);
        c.claims.add(JSON.stringify(parsed(b).requests));
      } else expect(after).toBe(before); // nothing counted on a refusal or a failed signature
    }
    for (const c of codes) {
      const used = book.list().find((x) => x.credits === c.credits)!.used;
      expect(used).toBeLessThanOrEqual(c.uses);
      expect(used).toBe(Math.min(c.uses, c.claims.size)); // one use per distinct claim, replays free
    }
    expect(codes.some((c) => c.claims.size > 0)).toBe(true); // the fuzzer did reach the redeeming path
  });

  it('Shielded invites: never a 500; tickets given per code per day never exceed its limit', async () => {
    const r = rng(SEED + 2), dir = tmp(), invites = new InviteBook(path.join(dir, 'inv.json'));
    const codes = Array.from({ length: 3 }, (_, k) => ({ code: invites.add(3 + k * 2), limit: 3 + k * 2, given: 0, claims: new Set<string>() }));
    for (let i = 0; i < ITERS; i++) {
      const c = r.pick(codes), b = body(r, c.code, 1 + r.int(3)), via = r.next() < 0.1 ? 'direct' : 'ohttp';
      const res = (await handleTickets(req('/v1/shielded/tickets', b, via), { issuer, invites })) as Res & { body: any };
      expect([200, 400, 403, 404, 413, 429]).toContain(res.status);
      if (res.status === 200) {
        const q = parsed(b), k = JSON.stringify(q.requests);
        if (!c.claims.has(k)) { c.given += q.requests.length; c.claims.add(k); }
        expect(res.body.left).toBeGreaterThanOrEqual(0);
      }
    }
    for (const c of codes) expect(c.given).toBeLessThanOrEqual(c.limit);
    expect(codes.some((c) => c.given > 0)).toBe(true);
  });

  it('sync mailboxes: never a 500; no answer without the auth secret; a full pull returns exactly the last pushed values', async () => {
    const r = rng(SEED + 3), store = new SyncStore(tmp(), () => Date.parse('2026-12-24T06:00:00Z'));
    store.holdMs = 0;
    const routes = store.routes();
    const boxes = Array.from({ length: 3 }, () => ({ id: r.hex(32), auth: r.hex(64), model: new Map<string, string>(), owner: undefined as string | undefined }));
    const keys = Array.from({ length: 8 }, () => r.hex(32));
    const val = () => r.hex(1 + r.int(40)) + '.' + r.hex(1 + r.int(40));
    for (let i = 0; i < ITERS; i++) {
      const bx = r.pick(boxes), op = r.pick(['push', 'push', 'pull', 'pull', 'delete', 'bad']);
      const auth = r.next() < 0.15 ? r.hex(64) : bx.auth;
      if (op === 'push') {
        const recs = r.next() < 0.15 ? r.pick<unknown>([...weird(), [{ k: 'zz', v: 'a.b' }], [{ k: keys[0], v: 'no dot' }], [{ k: '__proto__', v: 'a.b' }]]) : Array.from({ length: r.int(4) }, () => ({ k: r.pick(keys), v: val() }));
        const res = (await routes['POST /sync/push'](req('/sync/push', { id: bx.id, auth, records: recs }))) as Res;
        expect([200, 400, 403, 410, 413, 507]).toContain(res.status);
        if (res.status === 200) {
          // the first push makes the mailbox with its auth secret; after that only that secret pushes
          if (bx.owner === undefined) bx.owner = auth; else expect(auth).toBe(bx.owner);
          for (const x of recs as { k: string; v: string }[]) bx.model.set(x.k, x.v);
        } else if (bx.owner !== undefined && auth !== bx.owner) expect(res.status).toBe(403);
      } else if (op === 'pull') {
        const res = (await routes['POST /sync/pull'](req('/sync/pull', { id: bx.id, auth, since: r.pick([0, 0, -1, 1.5, 'x', 1e20]) }))) as Res & { body: any };
        expect([200, 403, 404]).toContain(res.status);
        if (bx.owner === undefined) { expect(res.status).toBe(404); continue; }
        if (auth !== bx.owner) { expect(res.status).toBe(403); continue; }
        expect(res.body.more).toBe(false);
        expect(new Map(res.body.records.map((x: any) => [x.k, x.v]))).toEqual(bx.model);
      } else if (op === 'delete') {
        const res = (await routes['POST /sync/delete'](req('/sync/delete', { id: bx.id, auth }))) as Res;
        expect([200, 403, 404]).toContain(res.status);
        if (res.status === 200) { expect(auth).toBe(bx.owner); bx.model.clear(); bx.owner = undefined; }
        else expect(bx.owner === undefined ? 404 : 403).toBe(res.status);
      } else {
        const p = r.pick(['POST /sync/push', 'POST /sync/pull', 'POST /sync/delete']);
        const b = r.pick<unknown>([{ id: bx.id.toUpperCase(), auth }, { id: bx.id, auth: auth.slice(1) }, { id: '../' + bx.id, auth }, 'null', '{', { id: bx.id + '0', auth }, { id: 7, auth }]);
        const res = (await routes[p](req(p, b, r.next() < 0.3 ? 'direct' : 'ohttp'))) as Res;
        expect(res.status).toBeLessThan(500);
        expect(res.status === 200 && p !== 'POST /sync/pull').toBe(false);
      }
    }
    expect(boxes.some((b) => b.model.size > 0)).toBe(true);
  });
});
