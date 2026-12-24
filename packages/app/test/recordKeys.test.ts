// SA-ttldisk: each chat record (and the chat list) has its own key in one OPFS file; deleting a chat removes its key
// first, and the list gets a new key when a chat leaves it. tests/browser/ttldisk.mjs reads a real profile's files.
import { describe, it, expect, beforeEach, vi } from 'vitest';

// A small in-memory OPFS: one directory, files replaced as a whole on close (like createWritable).
const files = new Map<string, string>();
class FakeHandle {
  constructor(public name: string) {}
  async getFile() { const t = files.get(this.name) ?? ''; return { text: async () => t }; }
  async createWritable() { let buf = ''; return { write: async (s: string) => { buf += s; }, close: async () => { files.set(this.name, buf); } }; }
}
const dir = {
  async getFileHandle(name: string, o?: { create?: boolean }) {
    if (!files.has(name)) { if (!o?.create) throw Object.assign(new Error('missing'), { name: 'NotFoundError' }); files.set(name, ''); }
    return new FakeHandle(name);
  },
  async removeEntry(name: string) { if (!files.delete(name)) throw Object.assign(new Error('missing'), { name: 'NotFoundError' }); },
};
vi.stubGlobal('FileSystemFileHandle', FakeHandle);
vi.stubGlobal('navigator', { storage: { getDirectory: async () => dir }, locks: { request: (_n: string, f: () => Promise<unknown>) => f() } });

const rk = await import('../src/lib/recordKeys.ts');
const { listLost } = await import('../src/lib/chats.ts');
const fileKeys = (name: string) => (JSON.parse(files.get(rk.KEYS_FILE) ?? '{"v":1,"k":{}}').k[name] ?? []).map((e: any) => e.id);

beforeEach(() => { files.clear(); rk._reset(); });

describe('record keys (SA-ttldisk)', () => {
  it('is available with OPFS writes and Web Locks', async () => {
    expect(await rk.available()).toBe(true);
  });

  it('gives a record one key that stays the same until something leaves it', async () => {
    let first = '', second = '';
    await rk.withKey('chat:a', false, async (e) => { first = e.id; return true; });
    await rk.withKey('chat:a', false, async (e) => { second = e.id; return true; });
    expect(second).toBe(first);
    expect(await rk.keyFor('chat:a', first)).toHaveLength(32);
    expect(fileKeys('chat:a')).toEqual([first]);
  });

  it('a fresh key replaces the old one only after the record was stored with it', async () => {
    let old = '';
    await rk.withKey('chats', false, async (e) => { old = e.id; return true; });
    let during: string[] = [], neu = '';
    await rk.withKey('chats', true, async (e) => { neu = e.id; during = fileKeys('chats'); return true; });
    expect(during).toEqual([old, neu]); // both on the disk while the record is written
    expect(fileKeys('chats')).toEqual([neu]);
    rk._reset(); // another tab: reads the file
    expect(await rk.keyFor('chats', old)).toBeUndefined();
    expect(await rk.keyFor('chats', neu)).toBeDefined();
  });

  it('a write that was dropped (vault locked or wiped meanwhile) keeps the key the stored record needs', async () => {
    let old = '';
    await rk.withKey('chats', false, async (e) => { old = e.id; return true; });
    await rk.withKey('chats', true, async () => false);
    expect(fileKeys('chats')[0]).toBe(old);
    expect(await rk.keyFor('chats', old)).toBeDefined();
  });

  it('a failed write keeps it too', async () => {
    let old = '';
    await rk.withKey('chats', false, async (e) => { old = e.id; return true; });
    await expect(rk.withKey('chats', true, async () => { throw new Error('disk full'); })).rejects.toThrow('disk full');
    expect(fileKeys('chats')).toContain(old);
  });

  it('deleting a record removes its key from the file before the record goes', async () => {
    let id = '';
    await rk.withKey('chat:a', false, async (e) => { id = e.id; return true; });
    await rk.withKey('chat:b', false, async () => true);
    let seen: string[] = ['x'];
    await rk.dropKey('chat:a', async () => { seen = fileKeys('chat:a'); });
    expect(seen).toEqual([]);
    expect(await rk.keyFor('chat:a', id)).toBeUndefined();
    expect(fileKeys('chat:b')).toHaveLength(1);
  });

  it('never replaces a file it cannot read', async () => {
    files.set(rk.KEYS_FILE, '{"v":1,"k":{"chat:a":[{"id":"x","key":"y"}]'); // cut short
    await expect(rk.withKey('chat:b', false, async () => true)).rejects.toBeInstanceOf(rk.DamagedKeys);
    expect(files.get(rk.KEYS_FILE)).toContain('chat:a');
    files.set(rk.KEYS_FILE, '{"v":2,"k":{}}');
    await expect(rk.dropKey('chat:a', async () => true)).rejects.toBeInstanceOf(rk.DamagedKeys);
    files.set(rk.KEYS_FILE, '{"v":1,"k":[]}');
    await expect(rk.withKey('chat:a', false, async () => true)).rejects.toBeInstanceOf(rk.DamagedKeys);
    expect(files.get(rk.KEYS_FILE)).toBe('{"v":1,"k":[]}');
  });

  it('panic and wipe remove the whole file', async () => {
    await rk.withKey('chat:a', false, async () => true);
    expect(await rk.dropAll()).toBe(true);
    expect(files.has(rk.KEYS_FILE)).toBe(false);
    expect(await rk.dropAll()).toBe(true); // nothing there: still gone
  });
});

describe('the chat list gets a new key when a title leaves it (SA-ttldisk)', () => {
  const item = (id: string, title: string) => ({ id, title, updatedAt: '2026-12-24T00:00:00.000Z', ttl: null });
  it('when a chat is deleted or renamed', () => {
    expect(listLost([item('a', 'one'), item('b', 'two')], [item('a', 'one')])).toBe(true);
    expect(listLost([item('a', 'one')], [item('a', 'renamed')])).toBe(true);
  });
  it('not when a chat is added, saved again or pinned', () => {
    expect(listLost([item('a', 'one')], [item('a', 'one'), item('b', 'two')])).toBe(false);
    expect(listLost([item('a', 'one')], [{ ...item('a', 'one'), updatedAt: '2026-12-25T00:00:00.000Z', pinned: true }])).toBe(false);
    expect(listLost([], [])).toBe(false);
  });
});
