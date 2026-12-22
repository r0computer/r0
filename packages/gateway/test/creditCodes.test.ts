// U-codes: credit codes give ordinary blind-signed Verified credits; one use per claim even under parallel redeems;
// only hashes are stored; wrong codes are limited for everyone together; relay only.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CodeBook, codeRoute, normalCode, codeHash, OPEN_LIMIT } from '../src/creditCodes.ts';
import { CreditIssuer } from '../src/credits.ts';
import { RateLimiter } from '../src/ratelimit.ts';
import { setLogSink } from '../src/log.ts';
import { prepareToken, SHIELDED_CREDIT_ORIGIN } from '../../attest/src/credits.ts';
import { b64url, b64urlDecode } from '../../attest/src/bytes.ts';

setLogSink(() => {});
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0-codes-')), 'credit-codes.json');
const req = (body: object, via: 'ohttp' | 'direct' = 'ohttp') => ({ method: 'POST', path: '/credits/code', query: new URLSearchParams(), headers: {}, body: new TextEncoder().encode(JSON.stringify(body)), via });

describe('credit codes', () => {
  it('make, list, revoke; only the hash is on disk; defaults and the open limit', () => {
    let now = Date.parse('2027-01-01T00:00:00Z');
    const f = tmp(), book = new CodeBook(f, () => now);
    const code = book.add({ credits: 100, note: 'friend\nof r0' });
    expect(code).toMatch(/^r0c-([A-Z2-7]{4}-){6}[A-Z2-7]{2}$/);
    expect(normalCode(code)).toHaveLength(26); // 130 bits
    expect(normalCode(' r0c-' + code.slice(4).toLowerCase().replace(/-/g, ' '))).toBe(normalCode(code));
    const disk = fs.readFileSync(f, 'utf8');
    expect(disk).not.toContain(normalCode(code));
    expect(disk).toContain(codeHash(code));
    expect((fs.statSync(f).mode & 0o777).toString(8)).toBe('600');
    const [c] = book.list();
    expect(c).toMatchObject({ credits: 100, uses: 1, used: 0, note: 'friend of r0', expires: '2027-01-31T00:00:00.000Z' });
    expect(() => book.add({ credits: 1001 })).toThrow(/1 to 1000/);
    expect(() => book.add({ credits: 1000, uses: 20 })).toThrow(/limit 20000.*--force/);
    expect(book.add({ credits: 1000, uses: 20, force: true })).toMatch(/^r0c-/);
    expect(book.openCredits()).toBe(20_100);
    expect(book.revoke(c.id)).toBe(1);
    expect(book.revoke('zz')).toBe(0);
    expect(book.openCredits()).toBe(20_000);
    now += 31 * 86400_000;
    expect(book.openCredits()).toBe(0); // expired codes are not open
    expect(OPEN_LIMIT).toBe(20_000);
  });

  it('redeem gives Verified credits; 10 parallel redeems of a one-use code give one set; a lost answer is answered again', async () => {
    const issuer = await CreditIssuer.create(), book = new CodeBook(tmp());
    const route = codeRoute(book, issuer);
    const code = book.add({ credits: 3 });
    const sets = await Promise.all(Array.from({ length: 10 }, () => Promise.all([0, 1, 2].map(() => prepareToken(issuer.publicKeyBytes)))));
    const res: any[] = await Promise.all(sets.map((s) => route(req({ code, requests: s.map((p) => b64url(p.request)) }))));
    const ok = res.filter((r) => r.status === 200);
    expect(ok.length).toBe(1);
    expect(res.filter((r) => r.status === 410).length).toBe(9);
    const i = res.indexOf(ok[0]);
    const tokens = await Promise.all(sets[i].map((p, k) => p.finalize(b64urlDecode(ok[0].body.responses[k]))));
    expect((await issuer.redeem(tokens)).ok).toBe(true);
    const again: any = await route(req({ code, requests: sets[i].map((p) => b64url(p.request)) }));
    expect(again.status).toBe(200);
    expect(again.body.responses).toEqual(ok[0].body.responses);
    expect(book.list()[0].used).toBe(1);
  });

  it('refusals: wrong count, expired, revoked, direct requests; wrong codes limited for everyone together', async () => {
    let now = Date.now();
    const issuer = await CreditIssuer.create(), book = new CodeBook(tmp(), () => now);
    const route = codeRoute(book, issuer, new RateLimiter(3, 60_000));
    const code = book.add({ credits: 2, uses: 2 });
    const two = async () => (await Promise.all([0, 1].map(() => prepareToken(issuer.publicKeyBytes)))).map((p) => b64url(p.request));
    expect(((await route(req({ code, requests: (await two()).slice(0, 1) }))) as any).body).toMatchObject({ code: 'count', credits: 2 });
    expect(((await route(req({ code, requests: await two() }, 'direct'))) as any).status).toBe(403);
    expect(((await route(req({ code, requests: await two() }))) as any).body.left).toBe(1);
    for (let k = 0; k < 3; k++) expect(((await route(req({ code: 'r0c-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AA', requests: await two() }))) as any).status).toBe(403);
    expect(((await route(req({ code, requests: await two() }))) as any).status).toBe(429); // even a right code waits a minute
    const book2 = new CodeBook(tmp(), () => now), route2 = codeRoute(book2, issuer);
    const c2 = book2.add({ credits: 2 });
    now += 31 * 86400_000;
    expect(((await route2(req({ code: c2, requests: await two() }))) as any).body.code).toBe('expired');
    const c3 = book2.add({ credits: 2 }); book2.revoke(codeHash(c3).slice(0, 12));
    expect(((await route2(req({ code: c3, requests: await two() }))) as any).body.code).toBe('unknown');
  });

  it('a code never signs with another key: Shielded requests give no Shielded credits', async () => {
    const issuer = await CreditIssuer.create(), sh = await CreditIssuer.create({ origin: SHIELDED_CREDIT_ORIGIN }), book = new CodeBook(tmp());
    const code = book.add({ credits: 1 });
    const p = await prepareToken(sh.publicKeyBytes, SHIELDED_CREDIT_ORIGIN);
    const r: any = await codeRoute(book, issuer)(req({ code, requests: [b64url(p.request)] }));
    if (r.status === 200) { const t = await p.finalize(b64urlDecode(r.body.responses[0])).catch(() => undefined); expect(t && (await sh.redeem([t])).ok).toBeFalsy(); }
    else expect(r.status).toBe(400);
  });
});
