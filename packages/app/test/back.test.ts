import { describe, it, expect } from 'vitest';
import { BackLayers } from '../src/ui/back.ts';

/** A tab's history: entries with a state; go() arrives later, as in browsers. */
function tab() {
  const entries: { state: any; page: string }[] = [{ state: null, page: 'other site' }, { state: null, page: 'r0' }];
  let at = 1; let t = 0; let seq = 0;
  const jobs: { id: number; at: number; f: () => void }[] = [];
  const later = (f: () => void, ms: number) => { jobs.push({ id: ++seq, at: t + ms, f }); return seq; };
  const hist = {
    get state() { return entries[at].state; },
    pushState(state: any) { entries.splice(at + 1); entries.push({ state, page: entries[at].page }); at++; },
    go(n: number) { later(() => { at += n; b.onPop(); }, 5); },
    href: () => entries[at].page,
    visit(page: string) { entries.splice(at + 1); entries.push({ state: null, page }); at++; later(() => b.onPop(), 1); },
  };
  const b = new BackLayers(hist, later, (id) => { const i = jobs.findIndex((j) => j.id === id); if (i >= 0) jobs.splice(i, 1); });
  const run = (ms = 200) => { const end = t + ms; for (;;) { jobs.sort((x, y) => x.at - y.at || x.id - y.id); if (!jobs.length || jobs[0].at > end) break; const j = jobs.shift()!; t = j.at; j.f(); } t = end; };
  return {
    b, run, where: () => entries[at].page, depth: () => entries[at].state?.r0layer ?? 0,
    back() { at--; if (entries[at].page === 'other site') return; b.onPop(); run(); },
    link(page: string) { entries.splice(at + 1); entries.push({ state: null, page }); at++; b.onPop(); },
    /** a sheet as a component: closing it removes the layer */
    sheet(log: string[], name: string) { const off = b.add(() => { log.push(name); later(off, 1); }); return off; },
  };
}

describe('Back closes what is open (U-back)', () => {
  it('closes the top layer first, then leaves', () => {
    const t = tab(), log: string[] = [];
    t.sheet(log, 'menu'); t.run(); t.sheet(log, 'account'); t.run();
    expect(t.depth()).toBe(2);
    t.back(); expect(log).toEqual(['account']); expect(t.depth()).toBe(1);
    t.back(); expect(log).toEqual(['account', 'menu']); expect(t.where()).toBe('r0');
    t.back(); expect(t.where()).toBe('other site');
  });
  it('a sheet closed with its button leaves no extra step', () => {
    const t = tab(); const off = t.sheet([], 'a'); t.run(); off(); t.run();
    expect(t.depth()).toBe(0); t.back(); expect(t.where()).toBe('other site');
  });
  it('one layer replaced by another in the same moment keeps one entry', () => {
    const t = tab(), log: string[] = []; const off = t.sheet(log, 'menu'); t.run(); off(); t.sheet(log, 'settings'); t.run();
    expect(t.depth()).toBe(1); t.back(); expect(log).toEqual(['settings']); expect(t.where()).toBe('r0');
  });
  it('a link inside a sheet is not undone when the sheet closes', () => {
    const t = tab(); const off = t.sheet([], 'menu'); t.run(); off(); t.link('how'); t.run(2000);
    expect(t.where()).toBe('how');
    t.back(); expect(t.where()).toBe('r0'); expect(t.depth()).toBe(0); // the menu's old entry is passed over
    t.back(); expect(t.where()).toBe('other site');
  });
  it('a page opened just after a sheet closed, while its entry is still being taken away, stays open', () => {
    const t = tab(); const off = t.sheet([], 'a'); t.run(); off(); t.run(2); // go(-1) is on its way
    t.link('how'); t.run(2000);
    expect(t.where()).toBe('how'); expect(t.depth()).toBe(0);
    t.back(); expect(t.where()).toBe('r0'); t.back(); expect(t.where()).toBe('other site');
  });
  it('opening and closing again and again never leaves the page by itself', () => {
    const t = tab();
    for (let i = 0; i < 40; i++) { const off = t.sheet([], 'x'); t.run(i % 7); off(); t.run((i * 37) % 11); if (i % 9 === 0) t.run(990); }
    t.run(5000); expect(t.where()).toBe('r0'); expect(t.depth()).toBe(0);
  });
});
