// NIGHT-54b: a wallet user who paid for credits on one device and goes on on another. Credits never sync; a backup that
// includes them carries them, and removing them on the first device afterwards makes that a move (one device each).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
const store = new Map<string, string>();
vi.mock('../src/lib/vault.ts', () => ({
  get: async (k: string) => (store.has(k) ? JSON.parse(store.get(k)!) : undefined),
  put: async (k: string, v: unknown) => { store.set(k, JSON.stringify(v)); },
  del: async (k: string) => { store.delete(k); },
}));
const credits = await import('../src/lib/credits.ts');
import type { Config } from '../src/lib/api';

const cfg = { models: [], issuerKey: 'VERIFIED-KEY', packs: [], main2: { key: 'MAIN-KEY' }, shielded: { creditKey: 'SH-KEY' } } as unknown as Config;
afterEach(() => store.clear());

describe('NIGHT-54b: moving credits to another device', () => {
  it('removes exactly the tokens in the backup, in each pocket, and keeps credits added since', async () => {
    await credits.importTokens(cfg, ['v1', 'v2', 'v3']);
    await credits.mainnet.importTokens(cfg, ['m1', 'm2']);
    await credits.shielded.importTokens(cfg, ['s1']);
    const inFile = { v: (await credits.snapshot(cfg)).tokens, b: (await credits.mainnet.snapshot(cfg)).tokens, s: (await credits.shielded.snapshot(cfg)).tokens };
    await credits.importTokens(cfg, ['v4']); // a free claim after the backup stays
    expect(await credits.removeTokens(cfg, inFile.v)).toBe(3);
    expect(await credits.mainnet.removeTokens(cfg, inFile.b)).toBe(2);
    expect(await credits.shielded.removeTokens(cfg, inFile.s)).toBe(1);
    expect((await credits.snapshot(cfg)).tokens).toEqual(['v4']);
    expect(await credits.mainnet.balance(cfg)).toBe(0);
    expect(await credits.shielded.balance(cfg)).toBe(0);
  });

  it('counts only tokens still here (some were spent after the backup); a second tap removes nothing', async () => {
    await credits.importTokens(cfg, ['v1', 'v2', 'v3']);
    const inFile = (await credits.snapshot(cfg)).tokens;
    await credits.take(cfg, 1);
    expect(await credits.removeTokens(cfg, inFile)).toBe(2);
    expect(await credits.removeTokens(cfg, inFile)).toBe(0);
    expect(await credits.balance(cfg)).toBe(0);
  });

  it('the second device is told how credits move, and that the address book and memory notes sync', () => {
    const app = ['App.tsx', 'Settings.tsx'].map((f) => readFileSync(new URL('../src/ui/' + f, import.meta.url), 'utf8')).join('\n');
    expect(app).not.toContain('credits stay on the device that has them');
    expect(app).toContain('a backup that includes credits (Settings, Back up) moves them here');
    expect(app).toContain('Your chats, folders, personas, address book and memory notes, end-to-end encrypted');
    const bk = readFileSync(new URL('../src/ui/Backup.tsx', import.meta.url), 'utf8');
    expect(bk).toMatch(/credits\.removeTokens\(cfg, m\.v\)/);
    expect(bk).toMatch(/shielded\.removeTokens/);
    expect(bk).toMatch(/mainnet\.removeTokens/);
  });
});
