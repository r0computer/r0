// U-restoresync: chats, folders and personas deleted while sync is on, then brought back from a backup, stay and reach
// the other device. The real sync.ts and backup merge; vault and network replaced.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SyncStore } from '../../gateway/src/syncStore.ts';
import { setLogSink } from '../../gateway/src/log.ts';
setLogSink(() => {});
let store = new Map<string, any>(); // the device in use; swapped to be another device
vi.mock('../src/lib/vault.ts', () => ({
  isUnlocked: () => true,
  get: async (k: string) => structuredClone(store.get(k)),
  put: async (k: string, v: unknown) => { store.set(k, structuredClone(v)); },
  del: async (k: string) => { store.delete(k); },
  update: async (k: string, change: (o: any) => any) => { const n = change(structuredClone(store.get(k))); if (n !== undefined) store.set(k, structuredClone(n)); return n ?? store.get(k); },
  keys: async () => [...store.keys()],
}));
const routes = new SyncStore(fs.mkdtempSync(path.join(os.tmpdir(), 'r0sync-'))).routes();
vi.mock('../../attest/src/client.ts', async (orig) => ({ ...(await orig<any>()), ohttpJson: async (_o: unknown, _m: string, p: string, b: any) => {
  const r = await routes['POST ' + p]({ method: 'POST', path: p, query: new URLSearchParams(), headers: {}, body: new TextEncoder().encode(JSON.stringify(b)), via: 'ohttp' } as any);
  return { status: r.status, data: JSON.parse(JSON.stringify(r.body)) };
} }));
vi.mock('../src/lib/api.ts', () => ({ ohttp: () => ({}) }));
const sync = await import('../src/lib/sync.ts');
const chats = await import('../src/lib/chats.ts');
const personas = await import('../src/lib/personas.ts');
const backup = await import('../src/lib/backup.ts');
const cfg = {} as any;

describe('restore while sync is on (U-restoresync)', () => {
  it('what comes back from a backup stays here and arrives on the other device', async () => {
    const A = store, B = new Map<string, any>();
    const at = new Date(Date.now() - 3600_000).toISOString();
    const folder = await chats.addFolder('Work') as any;
    const fid = folder?.id ?? (await chats.folders())[0].id;
    await chats.putSynced({ id: 'abcd', title: 'plans', model: 'm', createdAt: at, updatedAt: at, ttl: null, messages: [{ role: 'user', content: 'hi', at }] }, { folder: fid });
    A.set('personas', [{ id: 'p1', name: 'Editor', prompt: 'Be brief', updatedAt: at }]);
    const src = await chats.backupSource();
    const file = JSON.parse(JSON.stringify(backup.pick(src, false)));
    const code = await sync.enable();
    await sync.run(cfg);
    store = B; await sync.enable(code, cfg); await sync.run(cfg);
    expect((await chats.index()).map((x) => x.id)).toEqual(['abcd']);

    store = A;
    await chats.remove('abcd'); await chats.removeFolder(fid); await personas.remove('p1');
    await sync.run(cfg);
    store = B; await sync.run(cfg);
    expect(await chats.index()).toEqual([]);

    store = A;
    await chats.applyRestore(backup.merge({ ...(await chats.backupSource()), removed: { folders: await chats.removedFolders(), personas: await personas.removedIds() } }, file, 'k'));
    await sync.run(cfg); await sync.run(cfg);
    for (const d of [A, B]) {
      store = d; await sync.run(cfg);
      const [x] = await chats.index();
      expect(x?.id, 'chat').toBe('abcd');
      const f = await chats.folders();
      expect(f.map((y) => y.name), 'folder').toEqual(['Work']);
      expect(x.folder, 'the chat is in its folder').toBe(f[0].id);
      expect(((await store.get('personas')) as any[]).map((p) => p.name), 'persona').toEqual(['Editor']);
    }
  });
});
