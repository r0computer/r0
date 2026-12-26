// NIGHT-2u: the address book refuses a look-alike of a saved address and a second entry with the same label.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map<string, unknown>();
vi.mock('../src/lib/vault.ts', () => ({
  get: async (k: string) => structuredClone(store.get(k)),
  put: async (k: string, v: unknown) => { store.set(k, structuredClone(v)); },
  update: async (k: string, change: (o: any) => any) => { const n = change(structuredClone(store.get(k))); if (n !== undefined) store.set(k, structuredClone(n)); return n ?? store.get(k); },
  isUnlocked: () => true,
  keys: async () => [...store.keys()],
  del: async (k: string) => { store.delete(k); },
}));
const book = await import('../src/lib/addressBook.ts');

const V = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const LIKE = '0xd8da6b' + 'ee'.repeat(15) + '6045';
const OTHER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

describe('NIGHT-2u: saving into the address book', () => {
  beforeEach(() => store.clear());
  it('refuses a look-alike of a saved address, new or pasted over the entry', async () => {
    const ada = await book.save({ address: V, label: 'Ada' });
    await expect(book.save({ address: LIKE, label: 'Ada new' })).rejects.toThrow(/^Not saved: 0x[0-9a-fA-F]{40} looks like your saved address "Ada" but is a different one .* remove "Ada" first, then save this one\.$/);
    await expect(book.save({ id: ada.id, address: LIKE, label: 'Ada' })).rejects.toThrow(/looks like your saved address "Ada"/);
    expect((await book.list()).map((e) => e.address)).toEqual([V]);
  });
  it('refuses a second entry with the same label, in any letter case; the entry itself may keep it', async () => {
    const ada = await book.save({ address: V, label: 'Ada' });
    await expect(book.save({ address: OTHER, label: 'ada' })).rejects.toThrow(`Not saved: "Ada" is already the label of ${V}.`);
    await expect(book.save({ id: ada.id, address: V, label: 'Ada', note: 'friend' })).resolves.toMatchObject({ label: 'Ada', note: 'friend' });
    await expect(book.save({ address: OTHER, label: 'Bob' })).resolves.toMatchObject({ label: 'Bob' });
    expect((await book.list()).length).toBe(2);
  });
});
