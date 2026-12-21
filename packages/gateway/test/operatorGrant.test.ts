import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { takeRequest, readGrant, mintTokens, OPERATOR_DAILY_LIMIT } from '../src/operatorGrant.ts';
import { CreditIssuer } from '../src/credits.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r0-grant-'));

describe('operator test grant (P1e)', () => {
  it('counts live requests per UTC day and stops at the cap without counting the refused one', () => {
    const f = path.join(tmp(), 'g.json');
    const day1 = Date.parse('2026-12-20T10:00:00Z');
    for (let i = 1; i <= OPERATOR_DAILY_LIMIT; i++) expect(takeRequest(f, day1).requests).toBe(i);
    expect(() => takeRequest(f, day1)).toThrow(/40 of 40/);
    expect(readGrant(f, day1).requests).toBe(40);
    expect(takeRequest(f, Date.parse('2026-12-21T00:00:01Z'))).toEqual({ day: '2026-12-21', requests: 1 });
  });
  it('treats a broken counter file as zero, not as unlimited', () => {
    const f = path.join(tmp(), 'g.json');
    fs.writeFileSync(f, '{"day":"2026-12-20","requests":-5}');
    expect(readGrant(f, Date.parse('2026-12-20T01:00:00Z')).requests).toBe(0);
  });
  it('mints tokens the gateway issuer accepts, and never creates a new issuer key', async () => {
    const d = tmp(), key = path.join(d, 'issuer-key.json');
    await expect(mintTokens(key, 1)).rejects.toThrow(/not on this machine/);
    expect(fs.existsSync(key)).toBe(false);
    const gw = await CreditIssuer.create({ keyFile: key });
    const t = await mintTokens(key, 2);
    expect((await gw.redeem(t)).ok).toBe(true);
    await expect(mintTokens(key, 0)).rejects.toThrow();
    await expect(mintTokens(key, 65)).rejects.toThrow();
  });
  it('is not reachable from the gateway process (no route imports it)', () => {
    for (const f of fs.readdirSync(path.join(__dirname, '../src'))) if (f.endsWith('.ts') && f !== 'operatorGrant.ts')
      expect(fs.readFileSync(path.join(__dirname, '../src', f), 'utf8'), f).not.toMatch(/operatorGrant/);
  });
});
