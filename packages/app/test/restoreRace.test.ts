// U-restoretimer, U-restorerace: restoring a backup keeps a disappearing timer set on this device, and never undoes what
// changed on this device while the restore ran (another tab, sync, an answer finishing). Vault replaced by a map.
import { describe, it, expect, vi } from 'vitest';
let store = new Map<string, any>();
vi.mock('../src/lib/vault.ts', () => ({
  isUnlocked: () => true,
  get: async (k: string) => structuredClone(store.get(k)),
  put: async (k: string, v: unknown) => { store.set(k, structuredClone(v)); },
  del: async (k: string) => { store.delete(k); },
  update: async (k: string, change: (o: any) => any) => { const n = change(structuredClone(store.get(k))); if (n !== undefined) store.set(k, structuredClone(n)); return n ?? store.get(k); },
  keys: async () => [...store.keys()],
}));
const chats = await import('../src/lib/chats.ts');
const backup = await import('../src/lib/backup.ts');
const book = await import('../src/lib/addressBook.ts');
type Chat = import('../src/lib/chats.ts').Chat;

const NOW = Date.parse('2026-12-21T12:00:00Z');
const at = (h: number) => new Date(NOW + h * 3600_000).toISOString();
const chat = (id: string, updatedAt: string, extra: Partial<Chat> = {}): Chat => ({ id, title: 't' + id, model: 'm', createdAt: at(-10), updatedAt, ttl: null, messages: [{ role: 'user', content: 'hi ' + id, at: updatedAt }], ...extra } as Chat);
const file = (list: Chat[], extra: Partial<import('../src/lib/backup.ts').BackupData> = {}) => ({ exportedAt: '', chats: list, index: list.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, ttl: null })), folders: [], personas: [], ...extra });

describe('U-restoretimer: a timer set here outlives a newer copy from a backup', () => {
  it('keeps this device\'s timer on the merged chat and its list entry', () => {
    const here = { id: 'a1', title: 'ta1', updatedAt: at(-3), ttl: '1d' as const, expiresAt: at(14) };
    const m = backup.merge({ index: [here], folders: [], personas: [] }, file([chat('a1', at(-1))]), 'K', NOW);
    expect(m.report.updated).toBe(1);
    expect(m.write[0]).toMatchObject({ ttl: '1d', expiresAt: at(14) });
    expect(m.index.find((i) => i.id === 'a1')).toMatchObject({ ttl: '1d', expiresAt: at(14) });
  });
  it('a chat whose timer here has run out is not brought back', () => {
    const here = { id: 'a2', title: 'ta2', updatedAt: at(-30), ttl: '1d' as const, expiresAt: at(-1) };
    const m = backup.merge({ index: [here], folders: [], personas: [] }, file([chat('a2', at(-2))]), 'K', NOW);
    expect(m.write).toEqual([]);
    expect(m.report.expired).toBe(1);
  });
});

describe('U-restorerace: what changed during the restore stays', () => {
  it('new chats, newer answers, deleted folders and timers set meanwhile are kept', async () => {
    store = new Map();
    await chats.putSynced(chat('c1', at(-5)), {});
    await chats.putSynced(chat('c2', at(-5)), {});
    store.set('folders', [{ id: 'f1', name: 'Old' }]);
    store.set('personas', [{ id: 'p1', name: 'P', prompt: 'x' }]);
    // the restore reads this device, then the user unlocks the backup ...
    const src = await chats.backupSource();
    const b = file([chat('c1', at(-1)), chat('c2', at(-1)), chat('c3', at(-1))], { folders: [{ id: 'f2', name: 'New' }], personas: [{ id: 'p2', name: 'Q', prompt: 'y' } as any] });
    const m = backup.merge(src, b, 'K', NOW);
    expect(m.write.map((c) => c.id).sort()).toEqual(['c1', 'c2', 'c3']);
    // ... meanwhile: another tab starts a chat, an answer lands in c1, a timer is set on c2, folder f1 and persona p1 are deleted
    await chats.putSynced(chat('c9', at(0)), {});
    await chats.putSynced({ ...chat('c1', at(0)), messages: [{ role: 'user', content: 'newest', at: at(0) }] } as Chat, {});
    store.set('chat:c2', { ...store.get('chat:c2'), ttl: '1h', expiresAt: at(-9), createdAt: at(-10) });
    store.set('chats', store.get('chats').map((x: any) => (x.id === 'c2' ? { ...x, ttl: '1h', expiresAt: at(-9) } : x)));
    store.set('folders', []); store.set('personas', []);
    const done = await chats.applyRestore(m);
    expect([...done].sort()).toEqual(['c2', 'c3']);
    const list = await chats.index();
    expect(list.map((i) => i.id).sort()).toEqual(['c1', 'c2', 'c3', 'c9']);
    expect((await chats.load('c1'))!.messages[0].content).toBe('newest');
    expect(await chats.load('c2')).toMatchObject({ ttl: '1h', expiresAt: at(-9), createdAt: at(-10) });
    expect(list.find((i) => i.id === 'c2')).toMatchObject({ ttl: '1h', expiresAt: at(-9) });
    expect(store.get('folders')).toEqual([{ id: 'f2', name: 'New' }]);
    expect(store.get('personas').map((p: any) => p.id)).toEqual(['p2']);
  });
  it('the address book keeps entries changed or removed during the restore', async () => {
    store = new Map();
    const e = (id: string, n: string) => ({ id, address: '0x' + n.repeat(40), label: 'L' + id, updatedAt: at(-5) });
    store.set('addressbook', [e('a1', '1'), e('a2', '2')]);
    const m = backup.merge({ index: [], folders: [], personas: [], addresses: await book.list() }, file([], { addresses: [e('a1', '1'), e('a3', '3')] as any }), 'K', NOW);
    expect(m.newAddresses?.map((x) => x.id)).toEqual(['a3']);
    store.set('addressbook', [{ ...e('a1', '1'), label: 'renamed' }]); // meanwhile: a1 renamed, a2 removed
    await book.addEntries(m.newAddresses!);
    expect(store.get('addressbook').map((x: any) => [x.id, x.label])).toEqual([['a1', 'renamed'], ['a3', 'La3']]);
  });
});
