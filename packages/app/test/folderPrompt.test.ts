// U-folderprompt: instructions of a folder.
import { describe, it, expect, vi, beforeEach } from 'vitest';
const store = new Map<string, string>();
vi.mock('../src/lib/vault.ts', () => ({
  get: async (k: string) => (store.has(k) ? JSON.parse(store.get(k)!) : undefined),
  put: async (k: string, v: unknown) => { store.set(k, JSON.stringify(v)); },
  del: async (k: string) => { store.delete(k); },
  update: async (k: string, f: (o: any) => any) => { const n = f(store.has(k) ? JSON.parse(store.get(k)!) : undefined); if (n !== undefined) store.set(k, JSON.stringify(n)); },
}));
const chats = await import('../src/lib/chats.ts');
const { validFolder } = await import('../src/lib/organize.ts');
beforeEach(() => store.clear());

describe('U-folderprompt', () => {
  it('a new chat starts in the folder with a copy of its instructions; later edits and moves are respected', async () => {
    const id = (await chats.addFolder('Garden'))!.id;
    await chats.setFolderPrompt(id, '  Answer for a small garden. ');
    const f = (await chats.folders())[0];
    expect(f).toMatchObject({ name: 'Garden', prompt: 'Answer for a small garden.' });
    const c = chats.newChatIn(f, 'm');
    expect(c.persona).toEqual({ id: 'f-' + id, name: 'Garden', prompt: 'Answer for a small garden.' });
    c.messages.push({ role: 'user', content: 'hi', at: new Date().toISOString() });
    await chats.save(c);
    expect((await chats.index())[0].folder).toBe(id);
    expect(store.get('chat:' + c.id)).not.toContain('startIn');
    await chats.setFolderPrompt(id, 'Other.');
    expect((await chats.load(c.id))!.persona!.prompt).toBe('Answer for a small garden.');
    await chats.setFolder(c.id, undefined); await chats.save(c); // moved out: the next save does not put it back
    expect((await chats.index())[0].folder).toBeUndefined();
    await chats.setFolderPrompt(id, ' ');
    expect((await chats.folders())[0]).not.toHaveProperty('prompt');
    expect(chats.newChatIn((await chats.folders())[0], 'm').persona).toBeUndefined();
  });
  it('a folder from sync or a backup with wrong types is refused', () => {
    expect(validFolder({ id: 'a', name: 'b' })).toBe(true); expect(validFolder({ id: 'a', name: 'b', prompt: 'x', at: 'y' })).toBe(true);
    for (const f of [null, {}, { id: 'a', name: 'b', prompt: 5 }, { id: 'a', name: 'b', prompt: 'x'.repeat(100_001) }, { id: 'a', name: 'b', at: 1 }]) expect(validFolder(f)).toBe(false);
  });
});
