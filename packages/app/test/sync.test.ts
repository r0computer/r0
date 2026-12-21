import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newSyncCode, parseCode, formatCode, syncKeys, sealRecord, openRecord, recordKey } from '../../attest/src/sync.ts';
import { syncOnce, type LocalStore, type SyncState, type Call } from '../src/lib/syncEngine.ts';
import { SyncStore, LIMITS, ERASE_HOLD_MS } from '../../gateway/src/syncStore.ts';
import { setLogSink } from '../../gateway/src/log.ts';
import type { SyncPlain } from '../../attest/src/sync.ts';

setLogSink(() => {});
/** `hold`: keep the store's clock still after a delete, so the delete hold (review 110) applies; by default the clock
 *  moves past it, as these tests are about what happens when a mailbox is made again later. */
function server(o: { hold?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0sync-'));
  let t = Date.now();
  const store = new SyncStore(dir, () => t);
  const routes = store.routes();
  const seen: string[] = [];
  const call: Call = async (p, body) => {
    const raw = JSON.stringify(body); seen.push(raw);
    const res = await routes['POST ' + p]({ method: 'POST', path: p, query: new URLSearchParams(), headers: {}, body: new TextEncoder().encode(raw), via: 'ohttp' });
    if (p === '/sync/delete' && !o.hold) t += ERASE_HOLD_MS + 1;
    return { status: res.status, data: res.body };
  };
  return { dir, store, routes, call, seen, advance: (ms: number) => { t += ms; } };
}
/** In-memory device with the same rules as the app's store: chats by newer updatedAt, folders merged by id. */
function device() {
  const chats = new Map<string, { id: string; title: string; updatedAt: string; ttl?: string }>();
  let folders: { id: string; name: string }[] = [];
  let state: SyncState = { cursor: 0, sent: {} };
  const store: LocalStore = {
    async snapshot() {
      return [...[...chats.values()].filter((c) => !c.ttl).map((c) => ({ name: 'chat:' + c.id, updatedAt: c.updatedAt, data: c })),
        { name: 'folders', data: [...folders].sort((a, b) => a.id.localeCompare(b.id)) }];
    },
    async apply(p: SyncPlain) {
      if (p.name === 'folders') {
        const add = (p.data as any[]).filter((f) => !folders.some((x) => x.id === f.id));
        folders = [...folders, ...add].sort((a, b) => a.id.localeCompare(b.id));
        return add.length ? 'applied' : 'same';
      }
      const id = p.name.slice(5), have = chats.get(id);
      if (p.deleted) { if (!have) return 'same'; if (have.updatedAt <= p.updatedAt) { chats.delete(id); return 'applied'; } return 'older'; }
      if (have && have.updatedAt >= p.updatedAt) return have.updatedAt === p.updatedAt ? 'same' : 'older';
      chats.set(id, p.data as any); return 'applied';
    },
  };
  return { chats, get folders() { return folders; }, set folders(v) { folders = v; }, store, sync: async (code: string, call: Call, now?: () => string) => { const r = await syncOnce(syncKeys(code), state, store, call, now); state = r.state; return r; } };
}

describe('sync code and records', () => {
  it('code round-trips, tolerates spaces and capitals, rejects typos in length or alphabet', () => {
    const c = newSyncCode();
    expect(c).toMatch(/^r0sync-([a-z2-7]{4}-){12}[a-z2-7]{4}$/);
    expect(formatCode(parseCode(c))).toBe(c);
    expect(formatCode(parseCode(c.toUpperCase().replace(/-/g, ' ')))).toBe(c);
    expect(() => parseCode(c.slice(0, -1))).toThrow(/not a sync code/);
    expect(() => parseCode(c.replace(/.$/, '1'))).toThrow(/not a sync code/);
  });
  it('records are bound to their mailbox and slot; another code cannot open them', () => {
    const k = syncKeys(newSyncCode()), other = syncKeys(newSyncCode());
    const w = sealRecord(k, { name: 'chat:ab', updatedAt: 't', data: { secret: 'orchard' } });
    expect(w.v).not.toMatch(/orchard/);
    expect(openRecord(k, w).data).toEqual({ secret: 'orchard' });
    expect(() => openRecord(other, w)).toThrow();
    expect(() => openRecord(k, { ...w, k: recordKey(k, 'chat:cd') })).toThrow(); // moved to another slot
  });
});

describe('two devices and r0 server', () => {
  it('converge: chats both ways, newer edit wins, deletion travels, folders merge', async () => {
    const s = server(), code = newSyncCode();
    const A = device(), B = device();
    A.chats.set('a1', { id: 'a1', title: 'orchard plan', updatedAt: '2026-12-19T10:00:00Z' });
    A.chats.set('a2', { id: 'a2', title: 'disappearing', updatedAt: '2026-12-19T10:00:00Z', ttl: '1h' });
    A.folders = [{ id: 'f1', name: 'Work' }];
    B.chats.set('b1', { id: 'b1', title: 'bicycle repair', updatedAt: '2026-12-19T10:05:00Z' });
    B.folders = [{ id: 'f2', name: 'Home' }];
    await A.sync(code, s.call); await B.sync(code, s.call); await A.sync(code, s.call);
    expect([...A.chats.keys()].sort()).toEqual(['a1', 'a2', 'b1']);
    expect([...B.chats.keys()].sort()).toEqual(['a1', 'b1']); // disappearing chat never left A
    expect(A.folders.map((f) => f.id)).toEqual(['f1', 'f2']);
    expect(B.folders.map((f) => f.id)).toEqual(['f1', 'f2']);
    // newer edit on B wins on A
    B.chats.set('a1', { id: 'a1', title: 'orchard plan v2', updatedAt: '2026-12-19T11:00:00Z' });
    await B.sync(code, s.call); await A.sync(code, s.call);
    expect(A.chats.get('a1')!.title).toBe('orchard plan v2');
    // deletion on A reaches B
    A.chats.delete('b1');
    const r = await A.sync(code, s.call, () => '2026-12-19T12:00:00Z');
    expect(r.pushed).toBe(1);
    const rb = await B.sync(code, s.call);
    expect(rb.deleted).toBe(1);
    expect(B.chats.has('b1')).toBe(false);
    // steady state: nothing more to push
    expect((await A.sync(code, s.call)).pushed).toBe(0);
    expect((await B.sync(code, s.call)).pushed).toBe(0);
  });
  it('the server sees only ciphertext, opaque slots and a hash of the auth secret', async () => {
    const s = server(), code = newSyncCode(), k = syncKeys(code);
    const A = device();
    A.chats.set('chatid-quokka', { id: 'chatid-quokka', title: 'lighthouse keeper salary', updatedAt: '2026-12-19T10:00:00Z' });
    await A.sync(code, s.call);
    const files = fs.readdirSync(s.dir);
    expect(files).toEqual([k.id + '.json']);
    const stored = fs.readFileSync(path.join(s.dir, files[0]), 'utf8');
    for (const x of ['lighthouse', 'chatid-quokka', 'chat:', k.auth, code.slice(7, 20)]) expect(stored).not.toContain(x);
    for (const req of s.seen) expect(req).not.toContain('lighthouse');
  });
  it('wrong code is refused; only through the relay; limits hold', async () => {
    const s = server(), code = newSyncCode(), k = syncKeys(code);
    await device().sync(code, s.call);
    const A = device(); A.chats.set('x', { id: 'x', title: 't', updatedAt: '2026' });
    await A.sync(code, s.call);
    const bad = await s.call('/sync/pull', { id: k.id, auth: 'ab'.repeat(32), since: 0 });
    expect(bad.status).toBe(403);
    const direct = await s.routes['POST /sync/pull']({ method: 'POST', path: '/sync/pull', query: new URLSearchParams(), headers: {}, body: new TextEncoder().encode(JSON.stringify({ id: k.id, auth: k.auth })), via: 'direct' });
    expect(direct.status).toBe(403);
    expect((await s.call('/sync/push', { id: k.id, auth: k.auth, records: [{ k: 'zz', v: 'a.b' }] })).status).toBe(400);
    expect((await s.call('/sync/push', { id: k.id, auth: k.auth, records: Array.from({ length: LIMITS.perPush + 1 }, () => ({ k: 'a'.repeat(32), v: 'a.b' })) })).status).toBe(400);
    expect((await s.call('/sync/delete', { id: k.id, auth: k.auth })).status).toBe(200);
    expect((await s.call('/sync/pull', { id: k.id, auth: k.auth })).status).toBe(404);
  });
  it('a new device gets every record when the pull takes several pages (review 97a)', async () => {
    const s = server(), code = newSyncCode();
    const A = device();
    const big = 'x'.repeat(700_000);
    for (let i = 0; i < 12; i++) A.chats.set('c' + i, { id: 'c' + i, title: big + i, updatedAt: `2026-01-01T00:00:${String(i).padStart(2, '0')}Z` });
    await A.sync(code, s.call);
    const B = device();
    await B.sync(code, s.call);
    expect(B.chats.size).toBe(12);
    // the client alone also copes with a gateway that still answers the top version on every page
    const old: Call = async (p, body) => { const r = await s.call(p, body); if (p === '/sync/pull' && r.data?.more) r.data = { ...r.data, seq: r.data.top }; return r; };
    const C = device();
    await C.sync(code, old);
    expect(C.chats.size).toBe(12);
  }, 60_000);
  it('sync resumes after the mailbox was deleted and made again (review 97a)', async () => {
    const s = server(), code = newSyncCode(), k = syncKeys(code);
    const A = device(), B = device();
    for (let i = 0; i < 5; i++) A.chats.set('a' + i, { id: 'a' + i, title: 't', updatedAt: '2026-01-0' + (i + 1) });
    await A.sync(code, s.call); await B.sync(code, s.call);
    expect(B.chats.size).toBe(5);
    await s.call('/sync/delete', { id: k.id, auth: k.auth });
    const C = device(); C.chats.set('new', { id: 'new', title: 'n', updatedAt: '2026-02-01' });
    await C.sync(code, s.call); // a fresh mailbox: versions start again at 1
    await B.sync(code, s.call); // B's cursor is past the new top version
    expect(B.chats.has('new')).toBe(true);
  });
  it('a new mailbox is noticed by its epoch even when it already has more versions than the cursor; everything is pushed again (review 97e)', async () => {
    const s = server(), code = newSyncCode(), k = syncKeys(code);
    const A = device(), B = device();
    for (let i = 0; i < 3; i++) B.chats.set('b' + i, { id: 'b' + i, title: 't', updatedAt: '2026-01-0' + (i + 1) });
    await B.sync(code, s.call);
    const cursor = (await B.sync(code, s.call)).state.cursor;
    await s.call('/sync/delete', { id: k.id, auth: k.auth });
    for (let i = 0; i < 8; i++) A.chats.set('a' + i, { id: 'a' + i, title: 't', updatedAt: '2026-02-0' + (i + 1) });
    await A.sync(code, s.call); // the new mailbox is past B's cursor
    const r = await B.sync(code, s.call);
    expect(r.reset).toBe(true);
    expect(B.chats.size).toBe(11); // nothing in the new mailbox was skipped
    expect(r.pushed).toBeGreaterThanOrEqual(3);
    const D = device(); await D.sync(code, s.call);
    expect([...D.chats.keys()].filter((x) => x.startsWith('b')).sort()).toEqual(['b0', 'b1', 'b2']); // B's chats are there again
    expect(cursor).toBeGreaterThan(0);
    expect((await B.sync(code, s.call)).reset).toBeUndefined(); // steady again
    // a deleted mailbox with nothing new: the next push makes it again and re-sends everything
    await s.call('/sync/delete', { id: k.id, auth: k.auth });
    const r2 = await B.sync(code, s.call);
    expect(r2.reset).toBe(true);
    expect(r2.pushed).toBeLessThan(5); // review 98a: a second full re-upload the same day is not done
    await s.call('/sync/delete', { id: k.id, auth: k.auth });
    const later = () => new Date(Date.now() + 2 * 86400_000).toISOString();
    const r3 = await B.sync(code, s.call, later);
    expect(r3.pushed).toBeGreaterThanOrEqual(11); // a day later it is
  });
  it('review 105a: a full re-upload held back by the daily limit runs later, without a new reset', async () => {
    const s = server(), code = newSyncCode(), k = syncKeys(code);
    const B = device(), D = device();
    B.chats.set('b1', { id: 'b1', title: 'b', updatedAt: '2026-01-01' });
    await B.sync(code, s.call);
    await s.call('/sync/delete', { id: k.id, auth: k.auth });
    expect((await B.sync(code, s.call)).reset).toBe(true); // first reset today: full re-upload
    await s.call('/sync/delete', { id: k.id, auth: k.auth });
    D.chats.set('d1', { id: 'd1', title: 'd', updatedAt: '2026-02-01' });
    await D.sync(code, s.call); // D makes the mailbox again
    const r = await B.sync(code, s.call);
    expect(r.reset).toBe(true); // second reset the same day: held back
    const C0 = device(); await C0.sync(code, s.call);
    expect(C0.chats.has('b1')).toBe(false);
    const later = () => new Date(Date.now() + 3 * 86400_000).toISOString();
    const r2 = await B.sync(code, s.call, later); // no reset this time, but the held-back upload is due
    expect(r2.reset).toBeUndefined();
    expect(r2.pushed).toBeGreaterThanOrEqual(1);
    const C = device(); await C.sync(code, s.call);
    expect(C.chats.has('b1')).toBe(true);
    expect((await B.sync(code, s.call, later)).pushed).toBe(0); // done once
  });
  it('review 110: a deleted mailbox refuses pushes for a few minutes, so a late upload cannot make it again', async () => {
    const s = server({ hold: true }), code = newSyncCode(), k = syncKeys(code);
    const A = device();
    A.chats.set('a', { id: 'a', title: 'a', updatedAt: '2026-01-01' });
    await A.sync(code, s.call);
    expect((await s.call('/sync/delete', { id: k.id, auth: k.auth })).status).toBe(200);
    const late = await s.call('/sync/push', { id: k.id, auth: k.auth, records: [{ k: '0'.repeat(32), v: 'a.b' }] });
    expect(late.status).toBe(410);
    expect((await s.call('/sync/pull', { id: k.id, auth: k.auth, since: 0 })).status).toBe(404); // nothing was made
    expect((await s.call('/sync/delete', { id: k.id, auth: k.auth })).status).toBe(404); // the second delete of panic
    await expect(A.sync(code, s.call)).rejects.toThrow(/just deleted/);
    const other = syncKeys(newSyncCode()); // other mailboxes are not affected
    expect((await s.call('/sync/push', { id: other.id, auth: other.auth, records: [{ k: '0'.repeat(32), v: 'a.b' }] })).status).toBe(200);
    s.advance(ERASE_HOLD_MS + 1);
    expect((await A.sync(code, s.call)).pushed).toBeGreaterThan(0); // later, sync starts again
  });
  it('review 106: deletions reach a new mailbox even on a second reset the same day', async () => {
    const s = server(), code = newSyncCode(), k = syncKeys(code);
    const B = device(), S = device();
    B.chats.set('x', { id: 'x', title: 'x', updatedAt: '2026-01-01' });
    B.chats.set('keep', { id: 'keep', title: 'k', updatedAt: '2026-01-01' });
    await B.sync(code, s.call);
    S.chats.set('x', { id: 'x', title: 'x', updatedAt: '2026-01-01' }); // a stale device that still has x
    B.chats.delete('x'); await B.sync(code, s.call); // B deletes x
    await s.call('/sync/delete', { id: k.id, auth: k.auth });
    expect((await B.sync(code, s.call)).reset).toBe(true); // first reset: full re-upload
    await s.call('/sync/delete', { id: k.id, auth: k.auth });
    await S.sync(code, s.call); // the stale device puts x into the new mailbox
    const r = await B.sync(code, s.call);
    expect(r.reset).toBe(true); // second reset today: chats wait, tombstones do not
    expect(r.pushed).toBeGreaterThanOrEqual(1);
    const C = device(); await C.sync(code, s.call);
    expect(C.chats.has('x')).toBe(false);
  });
  it('review 98a: a reset never brings back a chat this device deleted, and deletions reach the new mailbox', async () => {
    const s = server(), code = newSyncCode(), k = syncKeys(code);
    const A = device(), B = device(), C = device();
    for (const id of ['x1', 'x2', 'x3']) A.chats.set(id, { id, title: id, updatedAt: '2026-12-01T00:00:00Z' });
    await A.sync(code, s.call); await B.sync(code, s.call);
    expect(B.chats.size).toBe(3);
    A.chats.delete('x1'); // deleted on A, not synced yet
    await s.call('/sync/delete', { id: k.id, auth: k.auth }); // say, panic on another device
    await B.sync(code, s.call); // B re-uploads x1..x3 into a new mailbox
    const r = await A.sync(code, s.call);
    expect(r.reset).toBe(true);
    expect(A.chats.has('x1')).toBe(false); // not brought back
    await B.sync(code, s.call);
    expect(B.chats.has('x1')).toBe(false); // A's deletion reached B through the new mailbox
    await C.sync(code, s.call);
    expect([...C.chats.keys()].sort()).toEqual(['x2', 'x3']);
    // a hostile epoch flip on A's next round also brings nothing back
    const flip: Call = async (p, b) => { const r = await s.call(p, b); if (p === '/sync/pull' && r.data) r.data = { ...r.data, epoch: 'other' }; return r; };
    A.chats.delete('x2');
    await A.sync(code, flip);
    expect(A.chats.has('x2')).toBe(false);
  });
  it('review 98a: a refused record is not marked as seen, so a fixed copy is taken later', async () => {
    const s = server(), code = newSyncCode();
    const A = device(), B = device();
    A.chats.set('y1', { id: 'y1', title: 'y', updatedAt: '2026-12-01T00:00:00Z' });
    await A.sync(code, s.call);
    const picky = { ...B.store, apply: async (p: SyncPlain) => (p.name === 'chat:y1' ? 'rejected' as const : B.store.apply(p)) };
    const r = await syncOnce(syncKeys(code), { cursor: 0, sent: {} }, picky, s.call);
    expect(r.rejected).toBe(1);
    expect(r.state.sent['chat:y1']).toBeUndefined();
  });
  it('a mailbox that is only read is not swept as idle (review 97g)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0sync-'));
    let t = Date.parse('2026-01-01T00:00:00Z');
    const mk = () => new SyncStore(dir, () => t);
    const k = syncKeys(newSyncCode());
    const req = (st: SyncStore, route: string, body: object) => st.routes()['POST ' + route]({ method: 'POST', path: route, query: new URLSearchParams(), headers: {}, body: new TextEncoder().encode(JSON.stringify({ id: k.id, auth: k.auth, ...body })), via: 'ohttp' });
    expect((await req(mk(), '/sync/push', { records: [{ k: '0'.repeat(32), v: 'a.b' }] })).status).toBe(200);
    for (let d = 0; d < 6; d++) { t += 20 * 86400_000; expect((await req(mk(), '/sync/pull', { since: 0 })).status).toBe(200); } // 120 days, a fresh process each time
    expect(mk().sweep()).toBe(0);
    t += 91 * 86400_000;
    expect(mk().sweep()).toBe(1);
  });
  it('the store as a whole has limits: mailboxes, bytes, free disk (review 97a)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0sync-'));
    let free = 10e9;
    const st = new SyncStore(dir, Date.now, { mailboxes: 2, totalBytes: 50_000, minFreeBytes: 1e9, cacheBytes: 10_000 }, () => free);
    const push = (k: ReturnType<typeof syncKeys>, n = 1, size = 10) => st.routes()['POST /sync/push']({ method: 'POST', path: '/sync/push', query: new URLSearchParams(), headers: {}, body: new TextEncoder().encode(JSON.stringify({ id: k.id, auth: k.auth, records: Array.from({ length: n }, (_, i) => ({ k: String(i).padStart(32, '0'), v: 'a'.repeat(size) + '.b' })) })), via: 'ohttp' });
    const a = syncKeys(newSyncCode()), b = syncKeys(newSyncCode()), c = syncKeys(newSyncCode());
    expect((await push(a)).status).toBe(200);
    expect((await push(b)).status).toBe(200);
    expect((await push(c)).status).toBe(507); // a third mailbox
    expect((await push(a, 3, 20_000)).status).toBe(507); // total bytes
    expect((await push(a, 1, 100)).status).toBe(200); // an existing mailbox may still change within the limits
    free = 1.5e9;
    expect((await push(b, 1, 100)).status).toBe(200);
    free = 0.5e9;
    expect((await push(b, 1, 100)).status).toBe(507); // disk headroom
    const again = new SyncStore(dir, Date.now, { mailboxes: 2, totalBytes: 50_000, minFreeBytes: 1e9, cacheBytes: 10_000 }, () => 10e9);
    expect((await again.routes()['POST /sync/push']({ method: 'POST', path: '/sync/push', query: new URLSearchParams(), headers: {}, body: new TextEncoder().encode(JSON.stringify({ id: c.id, auth: c.auth, records: [] })), via: 'ohttp' })).status).toBe(507); // counted from disk at start
  });
  it('a replayed old copy does not bring back a chat this device deleted; tombstones win with a slow clock (review 97b)', async () => {
    const s = server(), code = newSyncCode();
    const A = device(), B = device();
    A.chats.set('x', { id: 'x', title: 't', updatedAt: '2026-06-01T00:00:00.000Z' });
    await A.sync(code, s.call); await B.sync(code, s.call);
    // the server records the pull answer that still has the chat, to replay it later
    const k = syncKeys(code);
    const before = (await s.call('/sync/pull', { id: k.id, auth: k.auth, since: 0 })).data;
    A.chats.delete('x');
    await A.sync(code, s.call, () => '2026-01-01T00:00:00.000Z'); // A's clock is months behind; its own echo must not re-add x
    expect(A.chats.has('x')).toBe(false);
    await B.sync(code, s.call);
    expect(B.chats.has('x')).toBe(false); // the tombstone still counts as newer
    // a server replaying the pull answer from before the deletion does not bring the chat back on A
    await A.sync(code, async (p, body) => (p === '/sync/pull' ? { status: 200, data: { ...before, more: false } } : s.call(p, body)));
    expect(A.chats.has('x')).toBe(false);
  });
  it('mailboxes nobody used for 90 days are deleted', async () => {
    let t = Date.parse('2026-01-01');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0sync-'));
    const st = new SyncStore(dir, () => t);
    const k = syncKeys(newSyncCode());
    await st.routes()['POST /sync/push']({ method: 'POST', path: '/sync/push', query: new URLSearchParams(), headers: {}, body: new TextEncoder().encode(JSON.stringify({ id: k.id, auth: k.auth, records: [] })), via: 'ohttp' });
    t += 89 * 86400_000; expect(st.sweep()).toBe(0);
    t += 2 * 86400_000; expect(st.sweep()).toBe(1);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});

describe('list merge (folders, personas)', async () => {
  const { mergeLists } = await import('../src/lib/sync.ts');
  const valid = (x: any) => typeof x?.id === 'string';
  const time = (x: any) => x.at ?? '';
  it('adds from both sides, newer rename wins, a deletion anywhere removes it everywhere', () => {
    const mine = [{ id: 'a', name: 'Work', at: '1' }, { id: 'b', name: 'Old', at: '1' }];
    const remote = { items: [{ id: 'b', name: 'Renamed', at: '2' }, { id: 'c', name: 'Home', at: '1' }, { id: 'd', name: 'Gone', at: '1' }], removed: ['d'] };
    const m = mergeLists(mine, [], remote, valid, time)!;
    expect(m.items).toEqual([{ id: 'a', name: 'Work', at: '1' }, { id: 'b', name: 'Renamed', at: '2' }, { id: 'c', name: 'Home', at: '1' }]);
    expect(m.removed).toEqual(['d']);
    expect(mergeLists(m.items, m.removed, remote, valid, time)).toBeUndefined(); // already merged: no change
    expect(mergeLists(m.items, ['a', ...m.removed], { items: m.items, removed: m.removed }, valid, time)!.items.map((x) => x.id)).toEqual(['b', 'c']);
  });
  it('ignores malformed remote data', () => {
    expect(mergeLists([], [], { items: 'x' }, valid, time)).toBeUndefined();
    expect(mergeLists([], [], { items: [{ nope: 1 }], removed: [7] }, valid, time)).toBeUndefined();
  });
});
