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

// SA-shieldrefresh: the Shielded lists follow the gateway too; their keys stay as checked; a tab that loaded without a
// Shielded block (gateway just restarted) takes it later; a fresh /config without the block keeps the last list.
describe('refreshModels: Shielded', () => {
  const sh = (ids: string[], extra: any = {}) => ({ models: ids.map((id) => ({ id, name: id })), invite: true, ticketKey: 'TICKET-A', creditKey: 'CREDIT-A', ...extra });
  it('takes the new Shielded list and keeps the checked keys', async () => {
    const api = await import('../src/lib/api.ts');
    served = { ...base(), shielded: sh(['anthropic/x', 'openai/y'], { trial: { key: 'TRIAL-A', perDay: 5, maxOutput: 800, models: ['openai/y'] } }) };
    await api.loadConfig(true);
    served = { ...base(), shielded: sh(['openai/y', 'x-ai/z'], { ticketKey: 'TICKET-OTHER', creditKey: 'CREDIT-OTHER', trial: { key: 'TRIAL-OTHER', perDay: 5, maxOutput: 800, models: ['x-ai/z'] } }) };
    const n = (await api.refreshModels())!;
    expect(n.shielded!.models.map((m) => m.id)).toEqual(['openai/y', 'x-ai/z']);
    expect(n.shielded!.trial!.models).toEqual(['x-ai/z']);
    expect([n.shielded!.ticketKey, n.shielded!.creditKey, n.shielded!.trial!.key]).toEqual(['TICKET-A', 'CREDIT-A', 'TRIAL-A']);
    served = { ...base() }; // gateway restarted, list not read yet: keep the last one
    expect((await api.refreshModels())!.shielded!.models.map((m) => m.id)).toEqual(['openai/y', 'x-ai/z']);
    served = { ...base(), shielded: sh(['openai/y', 'x-ai/z']) }; // the owner closed the trial
    expect((await api.refreshModels())!.shielded!.trial).toBeUndefined();
  });
  it('a tab loaded while the gateway had no Shielded list takes it on the next read', async () => {
    const api = await import('../src/lib/api.ts');
    served = base();
    await api.loadConfig(true);
    served = { ...base(), shielded: sh(['anthropic/x']) };
    const n = (await api.refreshModels())!;
    expect(n.shielded!.models.map((m) => m.id)).toEqual(['anthropic/x']);
    expect(n.shielded!.ticketKey).toBe('TICKET-A');
  });
});

describe('waitsForShielded', () => {
  it('keeps a Shielded chat only while no Shielded list is there', async () => {
    const { waitsForShielded } = await import('../src/lib/turns.ts');
    const shChat = { messages: [{}, { shielded: true }] };
    expect(waitsForShielded(shChat, 0)).toBe(true);
    expect(waitsForShielded({ messages: [], shield: { map: [] } }, 0)).toBe(true);
    expect(waitsForShielded(shChat, 12)).toBe(false); // the list is there and the model left it: move as before
    expect(waitsForShielded({ messages: [{}, {}] }, 0)).toBe(false); // a Verified chat whose model left: move as before
  });
});
