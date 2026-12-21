// U-fulldisk, U-keepstorage: the vault on a full disk or after a lost database connection. A small stand-in for IndexedDB,
// with the events a browser sends: a full disk fires 'abort' on the transaction and no 'error' (seen in Chromium).
import { describe, it, expect, beforeEach } from 'vitest';
const stores: Record<string, Map<string, any>> = { kv: new Map(), meta: new Map() };
let full = false, onlyFull: string | undefined, opens = 0, conns: any[] = [];
function connection() {
  const c: any = { version: 1, closed: false, close() { c.closed = true; }, transaction(store: string) {
    if (c.closed) throw new DOMException('closing', 'InvalidStateError');
    const t: any = { error: null }, writes: (() => void)[] = [], m = stores[store];
    let over = false;
    const req = (f: () => any) => { const r: any = {}; queueMicrotask(() => { r.result = f(); r.onsuccess?.(); }); return r; };
    t.objectStore = () => ({
      get: (k: string) => req(() => m.get(k)), getAllKeys: () => req(() => [...m.keys()]),
      put: (v: any, k: string) => { if (full && (!onlyFull || k === onlyFull)) over = true; return req(() => { writes.push(() => m.set(k, v)); }); },
      delete: (k: string) => req(() => { writes.push(() => m.delete(k)); }), clear: () => req(() => { writes.push(() => m.clear()); }),
    });
    setTimeout(() => { if (over) { t.error = new DOMException('full', 'QuotaExceededError'); t.onabort?.(); } else { writes.forEach((w) => w()); t.oncomplete?.(); } }, 0);
    return t;
  } };
  conns.push(c);
  return c;
}
(globalThis as any).indexedDB = { open: () => { opens++; const r: any = {}; setTimeout(() => { r.result = connection(); r.onsuccess?.(); }, 0); return r; } };
const vault = await import('../src/lib/vault.ts');
const chats = await import('../src/lib/chats.ts');
const credits = await import('../src/lib/credits.ts');
const { promptsUser, deletesUnused } = await import('../src/lib/keepStorage.ts');

beforeEach(async () => { full = false; onlyFull = undefined; stores.kv.clear(); await vault.setupDevice(); });

describe('full disk', () => {
  it('a write that does not fit fails instead of never ending, and the next one works', async () => {
    await vault.put('a', 1);
    full = true;
    await expect(vault.update<number>('a', () => 2)).rejects.toBeInstanceOf(vault.StorageFull);
    expect(await vault.get('a')).toBe(1);
    full = false;
    expect(await vault.update<number>('a', (x) => x! + 1)).toBe(2); // the queue of this key is free again
  });
  it('an answer that cannot be stored leaves the stored chat as it was', async () => {
    const c = { ...chats.newChat('m', null), messages: [{ role: 'user' as const, content: 'q', at: '1' }] };
    await chats.save(c);
    full = true;
    await expect(chats.saveAnswer(c.id, [...c.messages, { role: 'assistant', content: 'a', at: '2' }], 'm')).rejects.toBeInstanceOf(vault.StorageFull);
    expect((await chats.load(c.id))!.messages).toHaveLength(1);
  });
  it('credits are not lost when only the usage history cannot be written', async () => {
    const cfg: any = { issuerKey: 'k' };
    await vault.put('credits', { issuerKey: 'k', tokens: ['t1', 't2'] });
    full = true; onlyFull = (await import('../src/lib/usage.ts')).USAGE_KEY;
    expect(await credits.take(cfg, 1, 'm')).toEqual(['t1']);
    expect(await credits.balance(cfg)).toBe(1);
  });
});

describe('lost connection', () => {
  it('is opened again once, for reads and writes', async () => {
    await vault.put('a', 1);
    const n = opens;
    conns.at(-1).closed = true;
    expect(await vault.get('a')).toBe(1);
    expect(opens).toBe(n + 1);
    conns.at(-1).closed = true;
    await vault.put('a', 5);
    expect(await vault.get('a')).toBe(5);
  });
  it('the browser says so first: the next use opens a new one', async () => {
    await vault.put('a', 1);
    const c = conns.at(-1); c.closed = true; c.onclose();
    expect(await vault.get('a')).toBe(1);
  });
  it('a write sealed before another tab replaced the vault is never written into the new one', async () => {
    await vault.put('a', 1);
    const before = stores.kv.get('a');
    const c = conns.at(-1), p = vault.put('a', 2);
    const real = c.transaction;
    c.transaction = (...x: any[]) => { c.onversionchange({ newVersion: 2 }); c.closed = true; c.transaction = real; return real(...x); }; // closes and locks in between
    await expect(p).rejects.toThrow();
    expect(stores.kv.get('a')).toBe(before);
  });
});

describe('which browsers', () => {
  const FF = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';
  const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
  const CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
  it('asks on its own only where no prompt appears, and warns about unused sites only in Safari', () => {
    expect([FF, SAFARI, CHROME].map(promptsUser)).toEqual([true, false, false]);
    expect([FF, SAFARI, CHROME].map((u) => deletesUnused(u, false))).toEqual([false, true, false]);
    expect(deletesUnused(SAFARI, true)).toBe(false);
  });
});
