import { describe, it, expect, vi, beforeEach } from 'vitest';
const calls: string[] = [];
let there = true;
let unlocked = true, syncCode: string | undefined = 'code', remote: 'ok' | 'fail' | 'hang' = 'ok';
vi.mock('../src/lib/vault.ts', () => ({ isUnlocked: () => unlocked, destroy: async () => { calls.push('destroy'); }, erasedElsewhere: () => { calls.push('erasedElsewhere'); }, stillThere: async () => there }));
vi.mock('../src/lib/chats.ts', () => ({ dropSearchCache: () => {} }));
vi.mock('../src/lib/sync.ts', () => ({
  halt: () => { calls.push('halt'); },
  settled: async () => { calls.push('settled'); },
  info: async () => { if (!unlocked) throw new Error('locked'); return syncCode ? { code: syncCode } : undefined; },
  deleteRemote: async (_c: unknown, code: string, retry: boolean) => {
    calls.push(`delete ${code} retry=${retry}`);
    if (remote === 'fail') throw new Error('no');
    if (remote === 'hang') await new Promise(() => {});
  },
}));
// like the browser's: stored keys are own enumerable properties, the methods are not
const mem = () => {
  const m = new Map<string, string>(), o: any = {};
  Object.defineProperties(o, {
    m: { value: m }, setItem: { value: (k: string, v: string) => { m.set(k, v); o[k] = v; } },
    removeItem: { value: (k: string) => { m.delete(k); delete o[k]; } },
  });
  return o;
};
Object.assign(globalThis, { localStorage: mem(), sessionStorage: mem() });
const { panicWipe, listenForPanic, checkOnResume } = await import('../src/lib/panic.ts');
const cfg = {} as any;

describe('panic wipe and sync (review 97c)', () => {
  beforeEach(() => { calls.length = 0; unlocked = true; syncCode = 'code'; remote = 'ok'; });
  it('deletes the synced copy first (no key rotation retry, which would read the vault), then the vault', async () => {
    const w = await panicWipe(cfg);
    expect(calls).toEqual(['halt', 'settled', 'destroy', 'delete code retry=false', 'delete code retry=false']); // the wipe does not wait for the server; the delete is sent twice (review 106)
    expect(w.removed.slice(0, 2)).toEqual(['synced copy', 'encrypted vault']);
    expect(w.syncLeft).toBeUndefined();
  });
  it('still wipes the device when r0 fails or does not answer in time, and says the synced copy is left', async () => {
    remote = 'fail';
    expect((await panicWipe(cfg)).syncLeft).toBe(true);
    remote = 'hang';
    const t = Date.now(), w = await panicWipe(cfg, 50);
    expect(Date.now() - t).toBeLessThan(1000);
    expect(w.syncLeft).toBe(true);
    expect(w.removed).toContain('encrypted vault');
  });
  it('asks nothing of r0 when sync is off, the vault is locked or there is no config', async () => {
    syncCode = undefined; await panicWipe(cfg);
    syncCode = 'code'; unlocked = false; await panicWipe(cfg);
    unlocked = true; const w = await panicWipe(undefined);
    expect(calls.filter((c) => c.startsWith('delete'))).toEqual([]);
    expect(w.syncLeft).toBeUndefined();
  });
  it('review 105a: other tabs are told; they halt sync and lock, and a tab ignores its own message', async () => {
    let seen = 0;
    const stop = listenForPanic(() => { seen++; });
    const other = new BroadcastChannel('r0-panic'), got: unknown[] = [];
    other.onmessage = (e) => got.push(e.data);
    await panicWipe(undefined);
    await new Promise((r) => setTimeout(r, 50));
    expect(got).toHaveLength(1); // another tab hears it
    expect(seen).toBe(0); // this tab's own listener does not react to its own panic
    calls.length = 0;
    other.postMessage({ t: 'panic', from: 'another-tab' });
    await new Promise((r) => setTimeout(r, 50));
    expect(seen).toBe(1);
    expect(calls).toEqual(['halt', 'erasedElsewhere']);
    other.postMessage({ t: 'something else' });
    await new Promise((r) => setTimeout(r, 50));
    expect(seen).toBe(1);
    stop(); other.close();
  });
  it('item 107: a tab coming back checks that its vault still exists', async () => {
    let erased = 0;
    calls.length = 0; there = true;
    expect(await checkOnResume(true, () => erased++)).toBe(false);
    there = false;
    expect(await checkOnResume(false, () => erased++)).toBe(false); // no vault in this tab (setup): nothing to say
    expect(erased).toBe(0);
    localStorage.setItem('r0-config', '{}');
    expect(await checkOnResume(true, () => erased++)).toBe(true);
    expect(erased).toBe(1);
    expect(calls).toEqual(['halt', 'erasedElsewhere']);
    expect(localStorage.m.has('r0-config')).toBe(false);
    there = true;
  });
  it('review 110: the resume check stays quiet while this tab is wiping itself', async () => {
    remote = 'hang'; there = false;
    let erased = 0;
    const w = panicWipe(cfg, 200);
    await new Promise((r) => setTimeout(r, 20));
    expect(await checkOnResume(true, () => erased++)).toBe(false);
    await w;
    expect(erased).toBe(0);
    there = true; remote = 'ok';
  });
});
