// U-twotabs, U-syncfork, U-searchstale, U-listrace: a chat in two tabs or on two devices loses nothing.
import { describe, it, expect, vi, beforeEach } from 'vitest';
let store = new Map<string, unknown>();
vi.mock('../src/lib/vault.ts', async () => {
  const { oneAtATime } = await import('../src/lib/keyQueue.ts');
  const tick = () => new Promise((r) => setTimeout(r, Math.random() * 2));
  const get = async (k: string) => { const s = store; await tick(); return structuredClone(s.get(k)); };
  const put = async (k: string, v: unknown) => { const s = store; await tick(); s.set(k, structuredClone(v)); };
  return { get, put, isUnlocked: () => true, keys: async () => [...store.keys()],
    del: (k: string) => oneAtATime(`vault:${k}`, async () => { await tick(); store.delete(k); }),
    update: (k: string, change: (o: any) => any) => oneAtATime(`vault:${k}`, async () => { const o = await get(k); const n = change(o); if (n === undefined) return o; await put(k, n); return n; }) };
});
const chats = await import('../src/lib/chats.ts');
const personas = await import('../src/lib/personas.ts');
const { store: local } = await import('../src/lib/sync.ts');
const { syncOnce } = await import('../src/lib/syncEngine.ts');
const { newSyncCode, syncKeys } = await import('../../attest/src/sync.ts');

let t = Date.now() - 3600_000;
const at = () => new Date((t += 1000)).toISOString();
const say = (role: 'user' | 'assistant', content: string) => ({ role, content, at: at() });
/** Writes a chat as the app would at a chosen time. */
async function write(c: any, messages: any[]) { const x = { ...c, messages, updatedAt: messages.at(-1).at, title: 'plan' }; delete x.expiresAt; await chats.putSynced(x, {}); return x; }

/** A tiny mailbox server and two devices, each with its own vault. */
function world() {
  const keys = syncKeys(newSyncCode());
  const recs = new Map<string, any>(); let seq = 0;
  const call = async (p: string, b: any) => {
    if (p === '/sync/push') { for (const r of b.records) recs.set(r.k, { ...r, ver: ++seq }); return { status: 200, data: { epoch: 'e' } }; }
    return { status: 200, data: { records: [...recs.values()].filter((r) => r.ver > b.since), seq, epoch: 'e' } };
  };
  const dev = () => ({ vault: new Map<string, unknown>(), state: { cursor: 0, sent: {} } as any });
  const on = async <T>(d: ReturnType<typeof dev>, f: () => Promise<T>) => { store = d.vault; chats.dropSearchCache(); return f(); };
  const sync = (d: ReturnType<typeof dev>, c: any = call) => on(d, async () => { const r = await syncOnce(keys, d.state, local, c); d.state = r.state; return r; });
  const all = (d: ReturnType<typeof dev>) => on(d, async () => (await chats.loadAll()).map((c) => ({ id: c.id, title: c.title, texts: c.messages.map((m) => m.content) })).sort((a, b) => a.id.localeCompare(b.id)));
  return { A: dev(), B: dev(), on, sync, all, call };
}

describe('a chat continued on two devices (U-syncfork)', () => {
  async function forked(newer: 'A' | 'B') {
    const w = world();
    const base = chats.newChat('m'), first = [say('user', 'q1'), say('assistant', 'a1')];
    await w.on(w.A, () => write(base, first));
    await w.sync(w.A); await w.sync(w.B);
    const later = (n: string) => [...first, say('user', `q ${n}`), say('assistant', `a ${n}`)];
    const order = newer === 'B' ? (['A', 'B'] as const) : (['B', 'A'] as const);
    for (const n of order) { const m = later(n); await w.on(w[n], () => write(base, m)); }
    return { w, base };
  }
  for (const newer of ['A', 'B'] as const) it(`keeps both versions on both devices, once (newer: ${newer})`, async () => {
    const { w, base } = await forked(newer);
    for (const d of [w.A, w.B, w.A, w.B, w.A]) await w.sync(d);
    const a = await w.all(w.A);
    expect(a).toEqual(await w.all(w.B));
    expect(a).toHaveLength(2);
    expect(a.find((c) => c.id === base.id)!.texts).toEqual(['q1', 'a1', `q ${newer}`, `a ${newer}`]);
    const other = a.find((c) => c.id !== base.id)!;
    expect(other.title).toBe('plan (other copy)');
    expect(other.texts).toEqual(['q1', 'a1', `q ${newer === 'A' ? 'B' : 'A'}`, `a ${newer === 'A' ? 'B' : 'A'}`]);
  });
  it('a round that failed after noticing makes no second copy when repeated', async () => {
    const { w } = await forked('B');
    await w.sync(w.A);
    await expect(w.sync(w.B, async (p: string, b: any) => { if (p === '/sync/push') throw new Error('offline'); return w.call(p, b); })).rejects.toThrow('offline');
    await w.sync(w.B); await w.sync(w.A);
    expect(await w.all(w.A)).toHaveLength(2);
    expect(await w.all(w.A)).toEqual(await w.all(w.B));
  });
  it('an edit or a continuation on one device only makes no copy', async () => {
    const w = world();
    const base = chats.newChat('m'), first = [say('user', 'q1'), say('assistant', 'a1')];
    await w.on(w.A, () => write(base, first)); await w.sync(w.A); await w.sync(w.B);
    const edited = [say('user', 'q1 edited'), say('assistant', 'a1 new')];
    await w.on(w.A, () => write(base, edited)); await w.sync(w.A); await w.sync(w.B);
    await w.on(w.B, () => write(base, [...edited, say('user', 'q2'), say('assistant', 'a2')])); await w.sync(w.B); await w.sync(w.A);
    for (const d of [w.A, w.B]) expect((await w.all(d)).map((c) => c.texts)).toEqual([['q1 edited', 'a1 new', 'q2', 'a2']]);
  });
});

describe('a chat in two tabs (U-twotabs)', () => {
  beforeEach(() => { store = new Map(); chats.dropSearchCache(); });
  it('finds what another tab added or deleted, and stays quiet otherwise', async () => {
    const c = chats.newChat('m'); c.messages = [say('user', 'q1'), say('assistant', 'a1')];
    await chats.save(c);
    expect(await chats.changedElsewhere(c, true)).toBeUndefined();
    await chats.saveAnswer(c.id, [...c.messages, say('user', 'q2')], 'm');
    expect((await chats.changedElsewhere(c, true) as any).messages).toHaveLength(3);
    await chats.remove(c.id);
    expect(await chats.changedElsewhere(c, true)).toBe('gone');
    expect(await chats.changedElsewhere(c, false)).toBeUndefined(); // never stored (saving failed): nothing was deleted
    expect(await chats.changedElsewhere({ ...c, incognito: true }, true)).toBeUndefined();
  });
  it('a question added to a stored chat keeps the title and timer set in another tab', async () => {
    const c = chats.newChat('m'); c.messages = [say('user', 'q1'), say('assistant', 'a1')];
    await chats.save(c);
    await chats.rename(c.id, 'mine'); await chats.setTimer(c.id, '1d');
    const s = await chats.saveAnswer(c.id, [...c.messages, say('user', 'q2')], 'm', c.saltSecret);
    expect(s).toMatchObject({ title: 'mine', ttl: '1d' });
    expect(s!.expiresAt).toBeTruthy();
  });
  it('an answer being written holds sync rounds', async () => {
    let end!: () => void;
    const p = chats.whileAnswering('x', () => new Promise<void>((r) => { end = r; }));
    expect(await chats.anyAnswering()).toBe(true);
    end(); await p;
    expect(await chats.anyAnswering()).toBe(false);
  });
});

describe('search and lists', () => {
  beforeEach(() => { store = new Map(); chats.dropSearchCache(); });
  it('a chat deleted while the search was reading does not stay in the search list (U-searchstale)', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) { const c = chats.newChat('m'); c.messages = [say('user', 'q' + i)]; await chats.save(c); ids.push(c.id); }
    const reading = chats.loadAll();
    await chats.remove(ids[0]);
    await reading;
    expect((await chats.loadAll()).map((c) => c.id)).not.toContain(ids[0]);
  });
  it('folders and personas added at the same moment as a sync round all stay (U-listrace)', async () => {
    const remote = (n: string) => ({ items: [{ id: 'r' + n, name: 'remote ' + n, prompt: 'x', at: '2026-01-01', updatedAt: '2026-01-01' }], removed: [] });
    await Promise.all([chats.addFolder('one'), local.apply({ name: 'folders', updatedAt: '', data: remote('1') } as any), chats.addFolder('two'),
      personas.save({ name: 'p1', prompt: 'x' }), local.apply({ name: 'personas', updatedAt: '', data: remote('2') } as any), personas.save({ name: 'p2', prompt: 'x' })]);
    expect((await chats.folders()).map((f) => f.name).sort()).toEqual(['one', 'remote 1', 'two']);
    expect((await personas.mine()).map((f) => f.name).sort()).toEqual(['p1', 'p2', 'remote 2']);
  });
});
