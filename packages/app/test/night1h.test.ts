// NIGHT-1h: a new user whose free credits were already taken on their network address (shared phone/office/VPN address).
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
const store = new Map<string, string>();
vi.mock('../src/lib/vault.ts', () => ({
  get: async (k: string) => (store.has(k) ? JSON.parse(store.get(k)!) : undefined),
  put: async (k: string, v: unknown) => { store.set(k, JSON.stringify(v)); },
  del: async (k: string) => { store.delete(k); },
}));
const ls = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => ls.get(k) ?? null, setItem: (k: string, v: string) => { ls.set(k, v); }, removeItem: (k: string) => { ls.delete(k); } };
const credits = await import('../src/lib/credits.ts');
const { freeTakenError } = await import('../src/lib/send.ts');
import type { Config } from '../src/lib/api';

const cfg = { models: [], issuerKey: 'VERIFIED-KEY', packs: [{ id: 'p100', credits: 100, price: '$0.10' }] } as unknown as Config;

beforeEach(() => { delete (globalThis as any).ethereum; });
afterEach(() => { store.clear(); ls.clear(); vi.unstubAllGlobals(); });

describe('NIGHT-1h', () => {
  it('a purchase with no wallet at all is refused at once: nothing prepared, nothing asked of r0', async () => {
    const fetch = vi.fn(async () => { throw new Error('no request expected'); });
    vi.stubGlobal('fetch', fetch);
    const progress: string[] = [];
    await expect(credits.buy(cfg, 'p100', (m) => progress.push(m))).rejects.toThrow(credits.NO_PAY_WALLET);
    expect(progress).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
    expect(credits.NO_PAY_WALLET).toMatch(/Nothing was paid\.$/);
  });

  it("remembers today's refused free claim per UTC day, and forgets it", () => {
    expect(credits.freeRefusedToday()).toBe(false);
    credits.setFreeRefused(true);
    expect(credits.freeRefusedToday()).toBe(true);
    expect([...ls.keys()]).toEqual([credits.FREE_REFUSED + new Date().toISOString().slice(0, 10)]);
    credits.setFreeRefused(false);
    expect(credits.freeRefusedToday()).toBe(false);
  });

  it('the out-of-credits error after a refusal points to what works today, not to the free credits again', () => {
    const t = freeTakenError(new Date('2026-12-25T08:35:00Z'));
    expect(t).toMatch(/already taken/);
    expect(t).toMatch(/00:00 UTC \(.*in 15 hours 25 minutes\)/);
    expect(t).toMatch(/use a code or buy test credits/);
    expect(t).not.toMatch(/Get free daily credits/);
    expect(t).toMatch(/Nothing was sent\.$/);
  });
});
