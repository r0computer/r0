// U-bigsync, U-syncfull: chats with pictures and documents, and a mailbox without room.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newSyncCode, syncKeys, recordKey } from '../../attest/src/sync.ts';
import { syncOnce, type LocalStore, type SyncState, type Call } from '../src/lib/syncEngine.ts';
import { pack, unpack, isPacked, BLOB_CHARS } from '../src/lib/syncBlobs.ts';
import { SyncStore, LIMITS } from '../../gateway/src/syncStore.ts';
import { setLogSink } from '../../gateway/src/log.ts';
setLogSink(() => {});

const noise = (n: number, seed: number) => { let x = seed, s = ''; while (s.length < n) { x = (x * 1103515245 + 12345) & 0x7fffffff; s += x.toString(36); } return s.slice(0, n); };
type C = { id: string; updatedAt: string; messages: { content: string; image?: { data: string }; extra?: undefined }[] };
const at = (n: number) => new Date(Date.UTC(2026, 11, 1) + n * 60_000).toISOString();

function server() {
  const store = new SyncStore(fs.mkdtempSync(path.join(os.tmpdir(), 'r0sync-')));
  const routes = store.routes(), log: { p: string; body: any; bytes: number }[] = [];
  const call: Call = async (p, body) => {
    const raw = JSON.stringify(body); log.push({ p, body, bytes: raw.length });
    const res = await routes['POST ' + p]({ method: 'POST', path: p, query: new URLSearchParams(), headers: {}, body: new TextEncoder().encode(raw), via: 'ohttp' });
    return { status: res.status, data: res.body };
  };
  return { call, log };
}
function device() {
  const chats = new Map<string, C>();
  let state: SyncState = { cursor: 0, sent: {} };
  const store: LocalStore = {
    async snapshot() { return [...[...chats.values()].map((c) => ({ name: 'chat:' + c.id, updatedAt: c.updatedAt, data: c })), { name: 'folders', data: [] }]; },
    async apply(p) {
      if (!p.name.startsWith('chat:')) return 'same';
      const id = p.name.slice(5), have = chats.get(id);
      if (p.deleted) { if (!have) return 'same'; if (have.updatedAt > p.updatedAt) return 'older'; chats.delete(id); return 'applied'; }
      if (have && have.updatedAt >= p.updatedAt) return have.updatedAt === p.updatedAt ? 'same' : 'older';
      chats.set(id, p.data as C); return 'applied';
    },
  };
  return { chats, get state() { return state; }, sync: async (code: string, call: Call) => { const r = await syncOnce(syncKeys(code), state, store, call); state = r.state; return r; } };
}
const picture = (n: number) => ({ content: 'look', image: { data: noise(600_000, n) } });

describe('pieces of a large chat', () => {
  it('a small chat stays as it is; long strings, surrogate pairs and undefined fields come back exactly', async () => {
    const small = { chat: { messages: [{ content: 'hi' }] } };
    expect(pack(small)).toEqual({ data: small, blobs: new Map() });
    const big = { chat: { a: undefined, text: 'x'.repeat(BLOB_CHARS - 1) + '\u{1F600}' + 'é"\n'.repeat(9000), list: [noise(20_000, 3), 5, null] } };
    const { data, blobs } = pack(big);
    expect(isPacked(data)).toBe(true);
    expect(JSON.stringify(data).length).toBeLessThan(1000);
    const get = async (hs: string[]) => new Map(hs.filter((h) => blobs.has(h)).map((h) => [h, blobs.get(h)!]));
    expect(await unpack(data as any, get)).toEqual(JSON.parse(JSON.stringify(big)));
    expect(await unpack(data as any, async () => new Map())).toBeUndefined();
    expect(await unpack({ ...(data as any), h: '0'.repeat(32) }, get)).toBeUndefined();
  });
  it('a chat that is long without any long string is cut as a whole', async () => {
    const long = { chat: { messages: Array.from({ length: 900 }, (_, i) => ({ content: noise(1000, i + 1) })) } };
    const { data, blobs } = pack(long);
    expect((data as any).parts.length).toBeGreaterThan(3);
    expect(await unpack(data as any, async (hs) => new Map(hs.map((h) => [h, blobs.get(h)!])))).toEqual(long);
  });
});

describe('sync of chats with pictures (U-bigsync)', () => {
  it('a chat of 2.4 MB arrives; a new message uploads no picture again; the device does not fetch its own upload', async () => {
    const s = server(), code = newSyncCode(), A = device(), B = device();
    A.chats.set('a1', { id: 'a1', updatedAt: at(1), messages: [picture(1), picture(2), picture(3), picture(4)] });
    const r = await A.sync(code, s.call);
    expect(r.tooLarge).toEqual([]);
    expect(Math.max(...s.log.map((x) => x.bytes))).toBeLessThan(1_300_000);
    await B.sync(code, s.call);
    expect(B.chats.get('a1')).toEqual(A.chats.get('a1'));

    s.log.length = 0;
    const c = A.chats.get('a1')!;
    A.chats.set('a1', { ...c, updatedAt: at(2), messages: [...c.messages, { content: 'and now?' }] });
    await A.sync(code, s.call);
    expect(s.log.reduce((n, x) => n + x.bytes, 0)).toBeLessThan(10_000);
    // B has the pictures only from an earlier round: it asks for just these slots
    await B.sync(code, s.call);
    expect(B.chats.get('a1')!.messages.length).toBe(5);
    expect(s.log.some((x) => x.p === '/sync/pull' && x.body.keys?.length)).toBe(true);
    expect((await A.sync(code, s.call)).pulled).toBe(0);
  });
  it('pieces a chat no longer needs, and those of a deleted chat, leave the server', async () => {
    const s = server(), code = newSyncCode(), A = device(), B = device(), k = syncKeys(code);
    A.chats.set('a1', { id: 'a1', updatedAt: at(1), messages: [picture(1), picture(2)] });
    await A.sync(code, s.call); await B.sync(code, s.call);
    const size = async () => (await s.call('/sync/pull', { id: k.id, auth: k.auth, since: 0 })).data.records.reduce((n: number, x: any) => n + x.v.length, 0);
    const before = await size();
    A.chats.set('a1', { id: 'a1', updatedAt: at(2), messages: [picture(1)] });
    await A.sync(code, s.call);
    expect(await size()).toBeLessThan(before * 0.6);
    await B.sync(code, s.call);
    expect(B.chats.get('a1')!.messages.length).toBe(1);
    B.chats.delete('a1');
    await B.sync(code, s.call);
    expect(await size()).toBeLessThan(5000);
    await A.sync(code, s.call);
    expect(A.chats.size).toBe(0);
  });
  it('a record whose piece is missing is refused, never shown without its picture', async () => {
    const s = server(), code = newSyncCode(), A = device(), B = device(), k = syncKeys(code);
    A.chats.set('a1', { id: 'a1', updatedAt: at(1), messages: [picture(1)] });
    await A.sync(code, s.call);
    const lost = recordKey(k, Object.keys(A.state.sent).find((n) => n.startsWith('blob:'))!);
    const r = await B.sync(code, async (p, b) => { const x = await s.call(p, b); return p === '/sync/pull' && x.data.records ? { ...x, data: { ...x.data, records: x.data.records.filter((w: any) => w.k !== lost) } } : x; });
    expect(r.rejected).toBe(1);
    expect(B.chats.size).toBe(0);
  });
  it('after the mailbox was made again every piece is sent again', async () => {
    const s = server(), code = newSyncCode(), A = device(), C = device(), k = syncKeys(code);
    A.chats.set('a1', { id: 'a1', updatedAt: at(1), messages: [picture(1)] });
    await A.sync(code, s.call);
    await s.call('/sync/delete', { id: k.id, auth: k.auth });
    const s2 = server();
    await A.sync(code, s2.call);
    await C.sync(code, s2.call);
    expect(C.chats.get('a1')).toEqual(A.chats.get('a1'));
  });
});

describe('a full mailbox (U-syncfull)', () => {
  it('says which chats did not fit, keeps the newest, and a deletion makes room again', async () => {
    const s = server(), code = newSyncCode(), A = device(), B = device();
    for (let i = 0; i < 14; i++) A.chats.set('c' + i.toString(16), { id: 'c' + i.toString(16), updatedAt: at(i), messages: [picture(i * 3 + 1), picture(i * 3 + 2), picture(i * 3 + 3)] });
    const r = await A.sync(code, s.call);
    expect(14 * 3 * 600_000 * 4 / 3).toBeGreaterThan(LIMITS.bytes);
    expect(r.noRoom?.length).toBeGreaterThan(0);
    expect(r.noRoom).toContain('chat:c0'); // the oldest
    await B.sync(code, s.call);
    expect(B.chats.has('cd')).toBe(true); // the newest
    expect(B.chats.size).toBe(14 - r.noRoom!.length);
    // before the fix, chats went first, the push was refused and the deletions behind them never left
    A.chats.delete('cd'); A.chats.delete('cc'); A.chats.delete('cb'); A.chats.delete('ca'); A.chats.delete('c9');
    const r2 = await A.sync(code, s.call);
    expect(r2.noRoom).toBeUndefined();
    await B.sync(code, s.call);
    expect([...B.chats.keys()].sort()).toEqual([...A.chats.keys()].sort());
  }, 60_000);
});
