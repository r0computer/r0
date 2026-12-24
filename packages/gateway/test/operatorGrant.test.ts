import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { takeRequest, readGrant, mintTokens, chargeCredits, OPERATOR_DAILY_LIMIT, OPERATOR_DAILY_USD, CREDIT_USD, OPERATOR_MAX_TOKENS } from '../src/operatorGrant.ts';
import { CreditIssuer } from '../src/credits.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r0-grant-'));

describe('operator test grant (P1e)', () => {
  it('counts live requests per UTC day and stops at the cap without counting the refused one', () => {
    const f = path.join(tmp(), 'g.json');
    const day1 = Date.parse('2026-12-20T10:00:00Z');
    expect(OPERATOR_DAILY_LIMIT).toBe(1000); expect(OPERATOR_DAILY_USD).toBe(5); expect(OPERATOR_MAX_TOKENS).toBe(1000); // owner decisions l, l2
    for (let i = 1; i <= OPERATOR_DAILY_LIMIT; i++) expect(takeRequest(f, day1).requests).toBe(i);
    expect(() => takeRequest(f, day1)).toThrow(/1000 of 1000/);
    expect(readGrant(f, day1).requests).toBe(1000);
    expect(takeRequest(f, Date.parse('2026-12-21T00:00:01Z'))).toEqual({ day: '2026-12-21', requests: 1, usd: 0 });
  }, 60_000); // 1,000 synced file writes: 15 s on a loaded build machine (SA-clock ship 2026-12-24), not a fault
  it('stops at about 5 USD a day of minted credits, before minting, and starts again the next day (decisions l, l2)', async () => {
    // day1 is today (UTC): mintTokens reads the real clock
    const d = tmp(), f = path.join(d, 'g.json'), key = path.join(d, 'issuer-key.json'), day1 = Date.now();
    const next = new Date(day1 - (day1 % 86_400_000) + 86_400_000 + 1000), nextDay = next.toISOString().slice(0, 10);
    await CreditIssuer.create({ keyFile: key });
    expect(chargeCredits(f, 4500, day1).usd).toBeCloseTo(4.5);
    expect(() => chargeCredits(f, 501, day1)).toThrow(/would pass today's 5 USD stop.*nothing was minted/);
    expect(readGrant(f, day1).usd).toBeCloseTo(4.5);
    expect(chargeCredits(f, 500, day1).usd).toBeCloseTo(5);
    // requests are left, but the money is not: the request counter refuses too
    expect(() => takeRequest(f, day1)).toThrow(/5\.000 of 5 USD already spent/);
    await expect(mintTokens(key, 1, f)).rejects.toThrow(/USD stop/);
    expect(readGrant(f, next.getTime())).toEqual({ day: nextDay, requests: 0, usd: 0 });
    expect(chargeCredits(f, 1, next.getTime()).usd).toBeCloseTo(0.001);
  });
  it('reads a file from before the USD stop as 0.02 USD per request, a broken spend as all spent, never as nothing', () => {
    const f = path.join(tmp(), 'g.json'), t = Date.parse('2026-12-22T10:00:00Z');
    fs.writeFileSync(f, '{"day":"2026-12-22","requests":20}');
    expect(readGrant(f, t).usd).toBeCloseTo(0.4);
    fs.writeFileSync(f, '{"day":"2026-12-22","requests":290}');
    expect(readGrant(f, t).usd).toBe(OPERATOR_DAILY_USD);
    fs.writeFileSync(f, '{"day":"2026-12-22","requests":3,"usd":"lots"}');
    expect(readGrant(f, t).usd).toBe(OPERATOR_DAILY_USD);
    fs.writeFileSync(f, '{"day":"2026-12-22","requests":0}');
    expect(readGrant(f, t).usd).toBe(0);
  });
  it('treats a broken counter file as zero, not as unlimited', () => {
    const f = path.join(tmp(), 'g.json');
    fs.writeFileSync(f, '{"day":"2026-12-20","requests":-5}');
    expect(readGrant(f, Date.parse('2026-12-20T01:00:00Z')).requests).toBe(0);
  });
  it('mints tokens the gateway issuer accepts, and never creates a new issuer key', async () => {
    const d = tmp(), key = path.join(d, 'issuer-key.json');
    const g = path.join(d, 'g.json');
    await expect(mintTokens(key, 1, g)).rejects.toThrow(/not on this machine/);
    expect(fs.existsSync(key)).toBe(false);
    const gw = await CreditIssuer.create({ keyFile: key });
    const t = await mintTokens(key, 2, g);
    expect((await gw.redeem(t)).ok).toBe(true);
    expect(readGrant(g).usd).toBeCloseTo(2 * CREDIT_USD);
    await expect(mintTokens(key, 0, g)).rejects.toThrow();
    await expect(mintTokens(key, 65, g)).rejects.toThrow();
    await expect(mintTokens(key, 1, '')).rejects.toThrow(/no grant file/);
    expect(readGrant(g).usd).toBeCloseTo(2 * CREDIT_USD); // refused mints count nothing
  });
  it('is not reachable from the gateway process (no route imports it)', () => {
    for (const f of fs.readdirSync(path.join(__dirname, '../src'))) if (f.endsWith('.ts') && f !== 'operatorGrant.ts')
      expect(fs.readFileSync(path.join(__dirname, '../src', f), 'utf8'), f).not.toMatch(/operatorGrant/);
  });
});
