// S1f: Shielded takes only bought Shielded credits, kept apart from Verified credits on the device.
import { describe, it, expect, vi, afterEach } from 'vitest';
const store = new Map<string, string>();
vi.mock('../src/lib/vault.ts', () => ({
  get: async (k: string) => (store.has(k) ? JSON.parse(store.get(k)!) : undefined),
  put: async (k: string, v: unknown) => { store.set(k, JSON.stringify(v)); },
  del: async (k: string) => { store.delete(k); },
}));
const credits = await import('../src/lib/credits.ts');
const { runShielded, setShieldedTransport } = await import('../src/lib/shieldTurn.ts');
const { SHIELDED_CREDIT_ORIGIN } = await import('../../attest/src/credits.ts');
import type { Config, Model } from '../src/lib/api';

const model: Model = { id: 'shielded/x', name: 'X', provider: 'p', credits: 2, context: 1000, maxOutput: 100 };
const cfg = { models: [], issuerKey: 'VERIFIED-KEY', packs: [{ id: 'p100', credits: 100, price: '$0.10' }], shielded: { models: [model], creditKey: 'SHIELDED-KEY' } } as unknown as Config;
const at = '2026-12-22T00:00:00.000Z';
const chat = { id: 'ab', title: 'New chat', model: model.id, createdAt: at, updatedAt: at, ttl: null, messages: [{ role: 'user' as const, content: 'hi', at }] } as any;

afterEach(() => { setShieldedTransport(undefined); store.clear(); });

describe('S1f: Shielded credits', () => {
  it('use their own origin, vault entry and key', () => {
    expect(credits.POCKETS.SHIELDED.origin).toEqual(SHIELDED_CREDIT_ORIGIN);
    expect(credits.POCKETS.SHIELDED.vault).not.toBe(credits.POCKETS.VERIFIED.vault);
    expect(credits.POCKETS.SHIELDED.key(cfg)).toBe('SHIELDED-KEY');
  });

  it('are never free, and are not on sale while the gateway gives no key', async () => {
    await expect(credits.shielded.claimFree(cfg, 5)).rejects.toThrow(/only bought/);
    const off = { ...cfg, shielded: { models: [model] } } as unknown as Config;
    await expect(credits.shielded.buy(off, 'p100')).rejects.toThrow(/not on sale/);
  });

  it('a Shielded message spends Shielded credits only; Verified credits stay; without Shielded credits nothing is sent', async () => {
    await credits.importTokens(cfg, ['v1', 'v2', 'v3']);
    let sent = 0, paid: string[] = [];
    setShieldedTransport(async function* (_c, a) { paid = await a.credits(10); sent++; yield { delta: 'ok' }; yield { finish: {} }; });
    const none = await runShielded(cfg, chat, model, { onVerified() {}, onDelta() {} });
    expect(none.error).toMatch(/Not enough Shielded credits/);
    expect(sent).toBe(0);
    expect(await credits.balance(cfg)).toBe(3);
    await credits.shielded.importTokens(cfg, ['s1', 's2', 's3']);
    const m = await runShielded(cfg, chat, model, { onVerified() {}, onDelta() {} });
    expect(m.content).toBe('ok');
    expect(paid).toEqual(['s1', 's2']);
    expect(await credits.shielded.balance(cfg)).toBe(1);
    expect(await credits.balance(cfg)).toBe(3);
  });

  it('a failed Shielded request gives the credits back to the Shielded wallet', async () => {
    await credits.shielded.importTokens(cfg, ['s1', 's2']);
    // eslint-disable-next-line require-yield
    setShieldedTransport(async function* (_c, a) { await a.credits(10); throw Object.assign(new Error('provider unavailable'), { status: 502 }); });
    const m = await runShielded(cfg, chat, model, { onVerified() {}, onDelta() {} });
    expect(m.error).toBeTruthy();
    expect(await credits.shielded.balance(cfg)).toBe(2);
    expect(await credits.balance(cfg)).toBe(0);
  });
});
