import { describe, it, expect } from 'vitest';
import { SwitchingUpstream } from '../src/upstream/switching.ts';
import type { Upstream, ModelInfo } from '../src/upstream/types.ts';

const m = (id: string): ModelInfo => ({ id, name: id, provider: 'p', credits: 1, context: 1, maxOutput: 1 });
const fake = (name: string, mode: 'demo' | 'live', ids: string[]) => ({
  name, mode, ids, refreshes: 0,
  models() { return this.ids.map(m); },
  async refresh() { this.refreshes++; },
  report: async () => ({ status: 200, body: new Uint8Array(), contentType: 'x' }),
  chat: async () => ({ status: 200, contentType: 'x', stream: (async function* () {})() }),
}) as Upstream & { refresh(): Promise<void>; ids: string[]; refreshes: number };

describe('SwitchingUpstream', () => {
  it('demo until a key appears, live when models attest, back to demo when the key is removed', async () => {
    let key: string | undefined;
    let t = 0;
    const demo = fake('demo', 'demo', ['demo/x']);
    let live = fake('near', 'live', []);
    const made: string[] = [];
    const s = new SwitchingUpstream(demo, () => key, (k) => { made.push(k); live = fake('near', 'live', []); return live; }, { now: () => t, retryMs: 100, refreshMs: 1000 });
    await s.tick();
    expect(s.mode).toBe('demo');
    key = 'k1';
    await s.tick();
    expect(made).toEqual(['k1']);
    expect(s.mode).toBe('demo'); // no attested models yet
    t = 50; await s.tick();
    expect(live.refreshes).toBe(1); // backoff: no retry before retryMs
    t = 150; await s.tick();
    expect(live.refreshes).toBe(2);
    live.ids = ['Qwen/Q'];
    await s.tick();
    expect(s.mode).toBe('live');
    expect(s.models().map((x) => x.id)).toEqual(['Qwen/Q']);
    t = 1200; await s.tick();
    expect(live.refreshes).toBe(3); // hourly-style refresh when live
    key = 'k2';
    await s.tick();
    expect(made).toEqual(['k1', 'k2']); // key rotation builds a new provider
    key = undefined;
    await s.tick();
    expect(s.mode).toBe('demo');
    expect((await s.signature('id', 'demo/x')).status).toBe(404); // demo fake has no signature()
  });
});
