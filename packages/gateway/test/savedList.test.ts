// U-restart: the checked lists survive a restart for a while, so the gateway answers at once.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadList, saveList, KEEP_SAVED_MS } from '../src/upstream/savedList.ts';
import { NearUpstream } from '../src/upstream/near.ts';
import { TinfoilUpstream, TINFOIL_CANDIDATES } from '../src/upstream/tinfoil.ts';
import { SwitchingUpstream } from '../src/upstream/switching.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-saved-')), f = (n: string) => path.join(dir, n);
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const never = (() => new Promise(() => {})) as any; // a provider that does not answer

describe('U-restart', () => {
  it('keeps recent entries only, and nothing from a broken file', () => {
    saveList(f('a'), [{ id: 'new', checkedAt: ago(1000) }, { id: 'old', checkedAt: ago(KEEP_SAVED_MS + 1000) }, { id: 'future', checkedAt: ago(-60_000) }, { id: 'none' }, { id: 'other', checkedAt: ago(1000) }]);
    expect(loadList(f('a'), Date.now(), (id) => id !== 'other').map((m) => m.id)).toEqual(['new']);
    fs.writeFileSync(f('b'), '{"half'); expect(loadList(f('b'), Date.now(), () => true)).toEqual([]);
    fs.writeFileSync(f('c'), '{"id":1}'); expect(loadList(f('c'), Date.now(), () => true)).toEqual([]);
    expect(loadList(f('missing'), Date.now(), () => true)).toEqual([]); expect(loadList(undefined, Date.now(), () => true)).toEqual([]);
  });
  it('Tinfoil: price and limits come from the build, the check from the file; a model no longer sold is not listed', () => {
    const c = TINFOIL_CANDIDATES[1];
    saveList(f('t'), [{ ...c, credits: 0, maxOutput: 9e9, checkedAt: ago(5000), checkedPartly: true, quick: 'user-1234' }, { id: 'tinfoil/gone', checkedAt: ago(5000) }]);
    const t = new TinfoilUpstream('K', never, undefined, undefined, undefined, undefined, undefined, f('t'));
    expect(t.models()).toEqual([{ ...c, checkedAt: expect.any(String), checkedPartly: true }]);
  });
  it('NEAR: a round writes the list, the next start has it at once, and a failed check takes a model off', async () => {
    const near = (state: string) => {
      const n = new NearUpstream('K', never, undefined, { file: f('n'), verify: async () => ({ state, checks: state === 'failed' ? [{ id: 'x', status: 'fail', label: 'x' }] : [], identity: {} }) as any });
      (n as any).report = async () => ({ status: 200, body: new Uint8Array(), contentType: 'x' });
      return n;
    };
    const { NEAR_CANDIDATES } = await import('../src/upstream/near.ts');
    const down = (async () => { throw new Error('catalog down'); }) as any; // the first round then checks r0's own candidates
    const a = near('verified'); (a as any).fetchImpl = down; await a.refresh();
    expect(a.models()).toHaveLength(NEAR_CANDIDATES.length);
    const b = near('verified');
    expect(b.models().map((m) => m.id)).toEqual(a.models().map((m) => m.id)); expect(b.models()[0].checkedAt).toBe(a.models()[0].checkedAt);
    // start() returns although the provider never answers, and the list is served
    const demo = { name: 'demo', mode: 'demo' as const, models: () => [] } as any;
    const s = new SwitchingUpstream(demo, () => 'key', () => near('verified')); await s.start(); s.stop();
    expect(s.mode).toBe('live'); expect(s.models().length).toBeGreaterThan(0);
    // without a saved list the caller waits for the round
    let done = false; const w = new SwitchingUpstream(demo, () => 'key', () => new NearUpstream('K', never)); void w.start().then(() => { done = true; }); w.stop();
    await new Promise((r) => setTimeout(r, 30)); expect(done).toBe(false);
  });
});
