import { describe, it, expect } from 'vitest';
import { layout, place, spread, spanFor, spanName, ticks, DAY, type Item } from '../src/roots.ts';
import { ago, utc } from '../src/format.ts';

const item = (id: number, age: number, receipts: number, keyLog = false): Item => ({ id, age, receipts, keyLog, root: '0x' + (id * 7919 + 13).toString(16).padStart(8, '0').repeat(8) });
const o = { pad: 20, line: 44 };

describe('roots timeline', () => {
  it('time runs from left to right between the edges', () => {
    const p = [DAY * 2, DAY, 6 * 3600, 3600, 600, 0].map((a) => place(a));
    expect(p[0]).toBe(0); expect(p[1]).toBe(0); expect(p.at(-1)).toBe(1);
    for (let i = 2; i < p.length; i++) expect(p[i] - p[i - 1]).toBeGreaterThan(0.14); // room for each label at 390 px
  });
  it('one tip for each receipt, a binary tree, and the rest as +N', () => {
    for (const n of [1, 2, 3, 7, 9, 40]) {
      const [t] = layout([item(1, 5000, n)], 1000, o).trees;
      expect(t.tips.length + t.extra).toBe(n);
      expect(t.lines.length).toBe(1 + 2 * (t.tips.length - 1)); // the trunk, and two branches for each pair
    }
  });
  it.each([[350], [390], [1080]])('trees never overlap or leave the drawing (%i px)', (w) => {
    const sets = [
      Array.from({ length: 24 }, (_, i) => item(i, 86_000 - i * 3600, 1 + (i * 13) % 60)),   // one batch every hour
      Array.from({ length: 9 }, (_, i) => item(i, 52_000 - i, [3, 1, 1, 1, 3, 8, 1, 1, 2][i])), // nine within seconds
      [item(1, 10, 500)],
    ];
    for (const s of sets) {
      const { trees } = layout(s, w, o);
      expect(trees).toHaveLength(s.length);
      let edge = o.pad - 0.2;
      for (const t of trees) {
        expect(t.cx - t.w / 2).toBeGreaterThanOrEqual(edge - 0.2); edge = t.cx + t.w / 2;
        for (const [x] of t.tips) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(w); }
      }
      expect(edge).toBeLessThanOrEqual(w - o.pad + 0.3);
    }
  });
  it('key log heads have a place on the line and no roots', () => {
    const { x, trees } = layout([item(1, 100, 0, true)], 390, o);
    expect(trees).toHaveLength(0); expect(x.get(1)).toBeGreaterThan(200);
  });
  it('widens to 3 or 7 days when the last 24 h has no receipt batch', () => {
    expect(spanFor(3600)).toBe(DAY); expect(spanFor(DAY)).toBe(DAY);
    expect(spanFor(DAY + 1)).toBe(3 * DAY); expect(spanFor(4 * DAY)).toBe(7 * DAY);
    expect(spanFor(30 * DAY)).toBe(7 * DAY); expect(spanFor(undefined)).toBe(7 * DAY);
    expect([DAY, 3 * DAY, 7 * DAY].map(spanName)).toEqual(['24 hours', '3 days', '7 days']);
    for (const span of [3 * DAY, 7 * DAY]) {
      const t = ticks(span), p = t.map(([a]) => place(a, span));
      expect(t[0][1]).toBe(`${span / DAY}d`); expect(p[0]).toBe(0); expect(p.at(-1)).toBe(1);
      for (let i = 1; i < p.length; i++) expect(p[i] - p[i - 1]).toBeGreaterThan(0.14); // room for each label at 390 px
    }
    // A batch 2 days old is on the line (not at its left edge) when 3 days are shown.
    const { x, trees } = layout([item(1, 2 * DAY, 4)], 390, { ...o, span: 3 * DAY });
    expect(trees).toHaveLength(1); expect(x.get(1)!).toBeGreaterThan(o.pad + 5);
  });
  it('spread keeps free columns where they are', () => { expect(spread([100, 300], [20, 20], 0, 400)).toEqual([100, 300]); });
  it('times read the same everywhere', () => {
    expect([5, 60, 3599, 3600, 90_000, 200_000].map(ago)).toEqual(['just now', '1 min ago', '59 min ago', '1 h 0 min ago', '1 day ago', '2 days ago']);
    expect(utc(1766281000)).toBe('21 Dec 2025, 01:36 UTC');
  });
});
