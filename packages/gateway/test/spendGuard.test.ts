import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SpendGuard, costOf, ownerNote, ethText, MAINNET_DAILY_LIMIT_WEI } from '../src/spendGuard.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r0-spend-'));
const E = 10n ** 18n;

describe('mainnet spend guard (MAIN1)', () => {
  it('allows up to the daily limit, counts reservations, records once, and starts again the next UTC day', () => {
    let now = Date.parse('2026-12-22T10:00:00Z');
    const g = new SpendGuard(path.join(tmp(), 's.json'), MAINNET_DAILY_LIMIT_WEI, () => now);
    expect(g.allows(MAINNET_DAILY_LIMIT_WEI)).toBe(true);
    expect(g.allows(MAINNET_DAILY_LIMIT_WEI + 1n)).toBe(false);
    g.reserve('0xa', E / 1000n);                    // 0.001 held for a sent transaction
    expect(g.spentToday()).toBe(E / 1000n);
    g.record('0xa', E / 2000n, 'anchor');           // it really cost 0.0005
    g.record('0xa', E / 2000n, 'anchor');           // the same transaction again counts once
    expect(g.spentToday()).toBe(E / 2000n);
    expect(g.allows(E * 15n / 10000n)).toBe(true);  // 0.0005 + 0.0015 = 0.002
    expect(g.allows(E * 15n / 10000n + 1n)).toBe(false);
    g.reserve('0xb', E / 1000n);
    g.release('0xb');                                // never reached the chain
    expect(g.spentToday()).toBe(E / 2000n);
    now = Date.parse('2026-12-23T00:00:01Z');
    expect(g.spentToday()).toBe(0n);
    expect(g.entries()).toHaveLength(1);
  });
  it('a reservation made before midnight counts for its own day', () => {
    let now = Date.parse('2026-12-22T23:59:59Z');
    const g = new SpendGuard(path.join(tmp(), 's.json'), MAINNET_DAILY_LIMIT_WEI, () => now);
    g.reserve('0xc', 5n);
    now = Date.parse('2026-12-23T00:00:30Z');
    g.record('0xc', 4n, 'anchor');
    expect(g.spentToday()).toBe(0n);
    now = Date.parse('2026-12-22T12:00:00Z');
    expect(g.spentToday()).toBe(4n);
  });
  it('cost is execution plus the L1 data fee', () => {
    expect(costOf({ gasUsed: 70_000n, effectiveGasPrice: 6_000_000n, l1Fee: 1_000n })).toBe(420_000_001_000n);
    expect(costOf({ gasUsed: 1n, effectiveGasPrice: 2n })).toBe(2n);
    expect(ethText(1_234_567_000_000_000n)).toBe('0.001234');
  });
  it('writes an owner note once per topic and day', () => {
    const f = path.join(tmp(), 'OWNER_TODO.md');
    fs.writeFileSync(f, '# For the owner\n');
    const t = Date.parse('2026-12-22T10:00:00Z');
    expect(ownerNote(f, 'topup', 'Top up', t)).toBe(true);
    expect(ownerNote(f, 'topup', 'Top up', t + 3600_000)).toBe(false);
    expect(ownerNote(f, 'topup', 'Top up', t + 86_400_000)).toBe(true);
    expect(fs.readFileSync(f, 'utf8').match(/Top up/g)).toHaveLength(2);
  });
});
