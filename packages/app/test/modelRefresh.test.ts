// Self-audit 2026-12-22: an open tab follows the gateway's hourly model checks. Only the model lists are taken from a
// fresh /config; the relay keys and the rest stay as they were checked (a rotated key goes through the key log check).
import { describe, it, expect, beforeEach } from 'vitest';

const store = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) };
let served: any;
(globalThis as any).fetch = async (u: any) => (String(u).endsWith('/config') ? new Response(JSON.stringify(served)) : new Response('no', { status: 404 }));
const base = () => ({ mode: 'live', provider: 'near-ai', issuerKey: 'ISSUER-A', gatewayKeyConfig: 'KEY-A', chain: { id: 8453 },
  models: [{ id: 'Qwen/A', name: 'A' }, { id: 'kimi/B', name: 'B' }], imageModels: [], audioModels: [], providers: [] });

describe('refreshModels', () => {
  beforeEach(() => store.clear());
  it('takes new and removed models, keeps the checked keys, and returns the same object when nothing changed', async () => {
    const api = await import('../src/lib/api.ts');
    expect(await api.refreshModels()).toBeUndefined(); // nothing loaded yet: nothing to refresh
    served = base();
    const first = await api.loadConfig();
    served = base();
    expect(await api.refreshModels()).toBe(first);
    served = { ...base(), gatewayKeyConfig: 'KEY-OTHER', issuerKey: 'ISSUER-OTHER', models: [{ id: 'kimi/B', name: 'B' }, { id: 'deepseek-ai/C', name: 'C' }] };
    const n = (await api.refreshModels())!;
    expect(n.models.map((m) => m.id)).toEqual(['kimi/B', 'deepseek-ai/C']);
    expect(n.gatewayKeyConfig).toBe('KEY-A');
    expect(n.issuerKey).toBe('ISSUER-A');
    expect(api.cachedConfig()!.models.map((m) => m.id)).toEqual(['kimi/B', 'deepseek-ai/C']);
    expect(JSON.parse(store.get('r0-config')!).gatewayKeyConfig).toBe('KEY-A');
  });
});
