import { describe, it, expect } from 'vitest';
import { keepAwake } from '../src/lib/wakeLock.ts';

function fake(o: { refuse?: boolean } = {}) {
  const log: string[] = []; let n = 0; const ls = new Set<() => void>();
  const doc = { visibilityState: 'visible', addEventListener: (_: string, f: () => void) => ls.add(f), removeEventListener: (_: string, f: () => void) => ls.delete(f) };
  const nav = { wakeLock: { request: async () => { if (o.refuse) throw new Error('NotAllowedError'); const id = ++n; log.push('take' + id); const s = { released: false, release: async () => { s.released = true; log.push('free' + id); } }; return s; } } };
  const hide = (s: any) => { doc.visibilityState = 'hidden'; s.released = true; ls.forEach((f) => f()); };
  const show = () => { doc.visibilityState = 'visible'; ls.forEach((f) => f()); };
  return { log, doc, nav, ls, hide, show };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('NIGHT-1t: the screen stays on while an answer comes in', () => {
  it('takes the lock and gives it back at the end', async () => {
    const f = fake(), stop = keepAwake(f.nav, f.doc); await tick();
    expect(f.log).toEqual(['take1']); stop(); await tick();
    expect(f.log).toEqual(['take1', 'free1']); expect(f.ls.size).toBe(0);
    stop(); await tick(); expect(f.log).toHaveLength(2);
  });
  it('takes it again when the page comes back during the answer, not after', async () => {
    const f = fake(); let s: any; const req = f.nav.wakeLock.request; f.nav.wakeLock.request = async () => (s = await req());
    const stop = keepAwake(f.nav, f.doc); await tick();
    f.hide(s); await tick(); expect(f.log).toEqual(['take1']); // hidden: the browser dropped it, nothing asked
    f.show(); await tick(); expect(f.log).toEqual(['take1', 'take2']);
    stop(); await tick(); f.show(); await tick(); expect(f.log).toEqual(['take1', 'take2', 'free2']);
  });
  it('an answer that ends before the lock arrives gives it back at once', async () => {
    const f = fake(), stop = keepAwake(f.nav, f.doc); stop(); await tick();
    expect(f.log).toEqual(['take1', 'free1']);
  });
  it('no Wake Lock, a refusal or a hidden page: nothing breaks', async () => {
    expect(() => keepAwake({}, undefined)()).not.toThrow();
    const r = fake({ refuse: true }); const stop = keepAwake(r.nav, r.doc); await tick(); stop(); expect(r.log).toEqual([]);
    const h = fake(); h.doc.visibilityState = 'hidden'; const s2 = keepAwake(h.nav, h.doc); await tick(); expect(h.log).toEqual([]); s2();
  });
});
