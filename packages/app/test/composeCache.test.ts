import { describe, it, expect, beforeEach, vi } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '../../attest/src/bytes.ts';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
const sent: unknown[] = [];
vi.mock('../../attest/src/client.ts', async (orig) => ({ ...(await orig<any>()), ohttpJson: async (_o: unknown, _m: string, _p: string, body: any) => { sent.push(body); return { status: 200, data: { data: Buffer.from(`file ${body.file}`).toString('base64url') } }; } }));
const { keptCompose, keepCompose, storeImportant, COMPOSE_KEY, MAX_FILES, MAX_FILE_BYTES } = await import('../src/lib/composeCache.ts');
const { composeFetcher } = await import('../src/lib/verify.ts');
const { R0_STORAGE_PREFIX } = await import('../src/lib/panic.ts');

const enc = (s: string) => new TextEncoder().encode(s);
const h = (b: Uint8Array) => bytesToHex(sha256(b));

describe('SA-firstload: compose files kept on the device by their signed hash', () => {
  beforeEach(() => { store.clear(); sent.length = 0; });

  it('keeps and returns a file only under its own SHA-256', () => {
    const b = enc('services: {}\n');
    keepCompose(h(b), b);
    expect(keptCompose(h(b))).toEqual(b);
    keepCompose(h(enc('other')), b); // wrong hash: not kept
    expect(keptCompose(h(enc('other')))).toBeUndefined();
    expect(keptCompose(undefined)).toBeUndefined();
    expect(keptCompose('zz')).toBeUndefined();
  });

  it('a changed kept copy is never returned and is dropped', () => {
    const b = enc('real file');
    keepCompose(h(b), b);
    const k = JSON.parse(store.get(COMPOSE_KEY)!);
    k.files[0][1] = Buffer.from('tampered').toString('base64url');
    store.set(COMPOSE_KEY, JSON.stringify(k));
    expect(keptCompose(h(b))).toBeUndefined();
    expect(JSON.parse(store.get(COMPOSE_KEY)!).files).toHaveLength(0);
    store.set(COMPOSE_KEY, '{broken');
    expect(keptCompose(h(b))).toBeUndefined();
  });

  it('stays within its limits and lives under the prefix the panic button clears', () => {
    expect(COMPOSE_KEY.startsWith(R0_STORAGE_PREFIX)).toBe(true);
    for (let i = 0; i < MAX_FILES + 5; i++) { const b = enc(`f${i}`); keepCompose(h(b), b); }
    expect(JSON.parse(store.get(COMPOSE_KEY)!).files).toHaveLength(MAX_FILES);
    expect(keptCompose(h(enc('f0')))).toBeUndefined();
    expect(keptCompose(h(enc(`f${MAX_FILES + 4}`)))).toBeDefined();
    const big = new Uint8Array(MAX_FILE_BYTES + 1);
    keepCompose(h(big), big);
    expect(keptCompose(h(big))).toBeUndefined();
  });

  it('the fetcher asks the relay once per file, then answers from the kept copy', async () => {
    const f = composeFetcher({} as any);
    const want = enc('file a.yml');
    expect(await f('r/x', 'c'.repeat(40), 'a.yml', h(want))).toEqual(want);
    expect(await f('r/x', 'c'.repeat(40), 'a.yml', h(want))).toEqual(want);
    expect(sent).toHaveLength(1);
    // A reply that does not match the signed hash is returned (the check then says so) but never kept.
    await f('r/x', 'c'.repeat(40), 'b.yml', h(enc('something else')));
    await f('r/x', 'c'.repeat(40), 'b.yml', h(enc('something else')));
    expect(sent).toHaveLength(3);
    // Without a hash nothing is looked up or kept.
    await f('r/x', 'c'.repeat(40), 'a.yml');
    expect(sent).toHaveLength(4);
  });

  it('the same file asked for several times at once goes out once', async () => {
    const f = composeFetcher({} as any);
    const want = enc('file c.yml');
    const got = await Promise.all([1, 2, 3].map(() => f('r/x', 'd'.repeat(40), 'c.yml', h(want))));
    for (const g of got) expect(g).toEqual(want);
    expect(sent).toHaveLength(1);
  });
});

describe('SA-quota: safety writes win over kept compose files', () => {
  beforeEach(() => { store.clear(); });

  it('drops the kept compose files when the store is full, then stores the value', () => {
    const b = enc('services: {}\n');
    keepCompose(h(b), b);
    const real = localStorage.setItem;
    // a store that is full while the compose copy is in it
    (localStorage as any).setItem = (k: string, v: string) => { if (store.has(COMPOSE_KEY)) throw new Error('QuotaExceededError'); store.set(k, v); };
    try {
      expect(storeImportant('r0-logged-blocks', '[1]')).toBe(true);
      expect(store.get('r0-logged-blocks')).toBe('[1]');
      expect(store.has(COMPOSE_KEY)).toBe(false);
    } finally { (localStorage as any).setItem = real; }
  });

  it('reports false and never throws when nothing can be stored', () => {
    const real = localStorage.setItem;
    (localStorage as any).setItem = () => { throw new Error('QuotaExceededError'); };
    try { expect(storeImportant('r0-keylog-head', 'x')).toBe(false); } finally { (localStorage as any).setItem = real; }
  });

  it('a plain write leaves the kept compose files alone', () => {
    const b = enc('kept');
    keepCompose(h(b), b);
    expect(storeImportant('r0-revocation-at', '1')).toBe(true);
    expect(keptCompose(h(b))).toEqual(b);
  });
});
