import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map<string, unknown>();
vi.mock('../src/lib/vault.ts', () => ({
  get: async (k: string) => { await new Promise((r) => setTimeout(r, 1)); return structuredClone(store.get(k)); },
  put: async (k: string, v: unknown) => { await new Promise((r) => setTimeout(r, 1)); store.set(k, structuredClone(v)); },
}));
const usage = await import('../src/lib/usage.ts');
const credits = await import('../src/lib/credits.ts');

const now = new Date('2026-12-19T15:00:00');
const at = (daysAgo: number, h = 12) => { const d = new Date(now); d.setDate(d.getDate() - daysAgo); d.setHours(h); return d.toISOString(); };

describe('usage maths', () => {
  const list: import('../src/lib/usage.ts').UsageEntry[] = [
    { at: at(0), kind: 'free', credits: 20 },
    { at: at(0), kind: 'spend', credits: 2, model: 'a' },
    { at: at(0), kind: 'spend', credits: 1, model: 'b' },
    { at: at(0), kind: 'refund', credits: 1, model: 'b' },
    { at: at(2), kind: 'spend', credits: 2, model: 'a' },
    { at: at(9), kind: 'spend', credits: 5, model: 'a' }, // outside the 7-day window
  ];
  it('per day: net spend, oldest first, empty days included', () => {
    const d = usage.perDay(list, 7, now);
    expect(d).toHaveLength(7);
    expect(d[6]).toEqual({ day: '2026-12-19', spent: 2 });
    expect(d[4].spent).toBe(2);
    expect(d.reduce((s, x) => s + x.spent, 0)).toBe(4);
    expect(usage.spentToday(list, now)).toBe(2);
  });
  it('per model: refunds cancel an answer', () => {
    expect(usage.perModel(list)).toEqual([{ model: 'a', spent: 9, answers: 3 }]);
  });
  it('per model: a refunded web search takes its credits off, not the answer', () => {
    const l: typeof list = [
      { at: at(0), kind: 'spend', credits: 7, model: 'a' }, { at: at(0), kind: 'refund', credits: 5, model: 'a', search: true },
      { at: at(0), kind: 'spend', credits: 7, model: 'b' }, { at: at(0), kind: 'refund', credits: 2, model: 'b' }, { at: at(0), kind: 'refund', credits: 5, model: 'b', search: true },
    ];
    expect(usage.perModel(l)).toEqual([{ model: 'a', spent: 2, answers: 1 }]); // b: nothing came, nothing counted
  });
  it('names a price range, or one price', () => { expect(usage.span([1, 3, 2])).toBe('1–3 credits'); expect(usage.span([1, 1])).toBe('1 credit'); expect(usage.span([2])).toBe('2 credits'); });
  it('keeps a bounded history', () => {
    let l: import('../src/lib/usage.ts').UsageEntry[] = [];
    for (let i = 0; i < usage.MAX_ENTRIES + 5; i++) l = usage.append(l, { at: at(0), kind: 'spend', credits: i });
    expect(l).toHaveLength(usage.MAX_ENTRIES);
    expect(l[0].credits).toBe(5);
  });
  it('low balance means fewer than three answers left', () => {
    expect(usage.isLow(5, 2)).toBe(true);
    expect(usage.isLow(6, 2)).toBe(false);
    expect(usage.isLow(0, 1)).toBe(false); // empty has its own notice
  });
});

describe('wallet writes the history', () => {
  beforeEach(() => store.clear());
  it('spends, refunds and parallel spends are all logged', async () => {
    const cfg = { issuerKey: 'k' } as any;
    store.set('credits', { issuerKey: 'k', tokens: ['1', '2', '3', '4', '5'] });
    const [a, b] = await Promise.all([credits.take(cfg, 2, 'm1'), credits.take(cfg, 1, 'm2')]);
    await credits.giveBack(cfg, b, 'm2');
    const u = await credits.usage();
    expect(u.map((e) => [e.kind, e.credits, e.model])).toEqual([['spend', 2, 'm1'], ['spend', 1, 'm2'], ['refund', 1, 'm2']]);
    expect(a).toHaveLength(2);
    await credits.clearUsage();
    expect(await credits.usage()).toEqual([]);
    expect(await credits.balance(cfg)).toBe(3); // clearing history never touches credits
  });
  it('incognito spends and refunds move credits but leave no history entry (review 97c)', async () => {
    const cfg = { issuerKey: 'k' } as any;
    store.set('credits', { issuerKey: 'k', tokens: ['1', '2', '3'] });
    const t = await credits.take(cfg, 2, 'secret-model', true);
    await credits.giveBack(cfg, t.slice(0, 1), 'secret-model', true);
    expect(await credits.usage()).toEqual([]);
    expect(await credits.balance(cfg)).toBe(2);
  });
});
