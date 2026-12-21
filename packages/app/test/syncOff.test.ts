// U-syncoff, U-synccode: turning sync off while a round runs, and joining with a wrong code. The real sync.ts, with the
// vault and the network replaced.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { newSyncCode } from '../../attest/src/sync.ts';
const store = new Map<string, any>();
vi.mock('../src/lib/vault.ts', () => ({
  isUnlocked: () => true,
  get: async (k: string) => structuredClone(store.get(k)),
  put: async (k: string, v: unknown) => { store.set(k, structuredClone(v)); },
  del: async (k: string) => { store.delete(k); },
  update: async (k: string, change: (o: any) => any) => { const n = change(structuredClone(store.get(k))); if (n !== undefined) store.set(k, structuredClone(n)); return n ?? store.get(k); },
  keys: async () => [...store.keys()],
}));
let answer: (path: string, body: any) => Promise<{ status: number; data: any }>;
const calls: string[] = [];
vi.mock('../../attest/src/client.ts', async (orig) => ({ ...(await orig<any>()), ohttpJson: async (_o: unknown, _m: string, p: string, b: any) => { calls.push(p); return answer(p, b); } }));
vi.mock('../src/lib/api.ts', () => ({ ohttp: () => ({}) }));
const sync = await import('../src/lib/sync.ts');
const cfg = {} as any;
const ok = async (p: string) => ({ status: 200, data: p === '/sync/pull' ? { seq: 0, top: 0, epoch: 'e', records: [], more: false } : { seq: 1, epoch: 'e' } });

beforeEach(() => { store.clear(); calls.length = 0; answer = ok; });

describe('turning sync off while a round runs (U-syncoff)', () => {
  for (const remote of [false, true]) it(`stays off and uploads nothing after it (${remote ? 'with' : 'without'} deleting the copy)`, async () => {
    await sync.enable();
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    answer = async (p) => { if (p === '/sync/pull') await held; return ok(p); };
    const round = sync.run(cfg);
    await vi.waitFor(() => expect(calls).toContain('/sync/pull'));
    const off = sync.disable(cfg, remote);
    release();
    await off; await round;
    expect(await sync.info()).toBeUndefined();
    const last = calls.lastIndexOf('/sync/delete');
    if (remote) expect(calls.slice(last + 1)).toEqual([]);
    expect(await sync.run(cfg)).toBeUndefined();
  });
  it('a round that fails after another tab turned sync off does not turn it on again', async () => {
    await sync.enable();
    answer = async () => { store.delete('sync'); return { status: 500, data: { error: 'x' } }; };
    await sync.run(cfg).catch(() => {});
    expect(await sync.info()).toBeUndefined();
  });
  it('when the copy cannot be deleted sync stays on, and works again', async () => {
    await sync.enable();
    answer = async (p) => (p === '/sync/delete' ? { status: 502, data: { error: 'down' } } : ok(p));
    await expect(sync.disable(cfg, true)).rejects.toThrow('down');
    expect(await sync.run(cfg)).toBeTruthy();
  });
});

describe('joining with a code (U-synccode)', () => {
  it('a code without a synced copy is refused and sync stays off', async () => {
    answer = async () => ({ status: 404, data: { error: 'no such mailbox' } });
    await expect(sync.enable(newSyncCode(), cfg)).rejects.toThrow(sync.NO_COPY);
    expect(await sync.info()).toBeUndefined();
    answer = ok;
    const c = newSyncCode();
    expect(await sync.enable(c, cfg)).toBe(c);
  });
});
