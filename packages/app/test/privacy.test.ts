import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map<string, unknown>();
vi.mock('../src/lib/vault.ts', () => ({
  get: async (k: string) => store.get(k),
  put: async (k: string, v: unknown) => { store.set(k, structuredClone(v)); },
  update: async (k: string, change: (o: any) => any) => { const n = change(store.get(k)); if (n !== undefined) store.set(k, structuredClone(n)); return n ?? store.get(k); },
}));
const chats = await import('../src/lib/chats.ts');
const { globalAction, SHORTCUTS } = await import('../src/lib/shortcuts.ts');

describe('incognito chats', () => {
  beforeEach(() => store.clear());
  it('are never written to the vault', async () => {
    const c = { ...chats.newChat('m'), incognito: true };
    c.messages.push({ role: 'user', content: 'secret', at: new Date().toISOString() });
    await chats.save(c);
    expect([...store.keys()]).toEqual([]);
    expect(await chats.index()).toEqual([]);
  });
  it('normal chats still are', async () => {
    const c = chats.newChat('m');
    c.messages.push({ role: 'user', content: 'hello', at: new Date().toISOString() });
    await chats.save(c);
    expect(store.has('chat:' + c.id)).toBe(true);
    expect((await chats.index()).map((x) => x.title)).toEqual(['hello']);
  });
});

describe('readable export (review 97c)', () => {
  beforeEach(() => store.clear());
  it('leaves out disappearing chats', async () => {
    const keep = chats.newChat('m', null as any), gone = chats.newChat('m', '1h' as any);
    keep.messages.push({ role: 'user', content: 'kept', at: new Date().toISOString() });
    gone.messages.push({ role: 'user', content: 'vanishing', at: new Date().toISOString() });
    await chats.save(keep); await chats.save(gone);
    expect((await chats.index()).length).toBe(2);
    const j = JSON.parse(await (await chats.exportAll()).text());
    expect(j.chats.map((c: any) => c.id)).toEqual([keep.id]);
  });
});

describe('panic shortcut', () => {
  const ev = (key: string, o: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) =>
    ({ key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, target: null, ...o });
  it('maps Mod+Shift+X to panic on both platforms', () => {
    expect(globalAction(ev('X', { ctrlKey: true, shiftKey: true }), false)).toBe('panic');
    expect(globalAction(ev('x', { metaKey: true, shiftKey: true }), true)).toBe('panic');
  });
  it('needs the modifier and shift', () => {
    expect(globalAction(ev('x', { ctrlKey: true }), false)).toBeUndefined();
    expect(globalAction(ev('x', { shiftKey: true }), false)).toBeUndefined();
  });
  it('is listed in the help with the press-twice hint', () => {
    expect(SHORTCUTS.find((s) => s.action === 'panic')?.label).toMatch(/twice/);
  });
});
