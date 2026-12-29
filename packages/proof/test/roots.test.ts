import { describe, it, expect } from 'vitest';
import { dayTree, nearest, names, spanFor, spanName, DAY, type Item, type Twig } from '../src/roots.ts';
import { ago, utc } from '../src/format.ts';

const item = (id: number, age: number, receipts: number, keyLog = false): Item => ({ id, age, receipts, keyLog, root: '0x' + (id * 7919 + 13).toString(16).padStart(8, '0').repeat(8) });
/** n batches spread over the day like a busy one: a few quiet hours, 1 to 9 receipts each */
const day = (n: number) => Array.from({ length: n }, (_, i) => item(i, Math.floor(((n - i) / (n + 1)) * DAY), 1 + ((i * 7) % 9)));
const TAU = 2 * Math.PI;
const angle = (x: number, y: number) => (Math.atan2(x, -y) + TAU) % TAU;
/** every point of a path (start, control and end points) */
const points = (d: string) => { const v = (d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number), out: [number, number][] = []; for (let i = 0; i + 1 < v.length; i += 2) out.push([v[i], v[i + 1]]); return out; };
const paths = (t: Twig) => [t.trunk, t.branch, ...t.twigs];

describe('PROOF-tree: the day as one round tree', () => {
  it.each([[360], [600]])('none: nothing drawn, no names (%i px)', (size) => {
    const g = dayTree([], size);
    expect(g.trees).toEqual([]); expect(g.names).toEqual([]);
    expect(dayTree([item(1, 100, 0, true)], size).trees).toEqual([]); // key log heads are not drawn
  });

  it.each([[0], [1], [3], [124], [600], [1440]])('%i batches: order in time, room between tips, nothing crosses', (count) => {
    for (const size of [328, 398, 600]) {
      const items = day(count), g = dayTree(items, size, { names: names() }), { R, hub, trees } = g;
      expect(trees).toHaveLength(count);
      expect(trees.map((t) => t.id)).toEqual(items.map((i) => i.id)); // oldest first, clockwise
      let last = 0;
      for (const t of trees) {
        expect(t.from).toBeGreaterThanOrEqual(last - 1e-9); expect(t.to).toBeGreaterThan(t.from); last = t.to; // own wedges, in order
        expect(t.a).toBeGreaterThanOrEqual(t.from); expect(t.a).toBeLessThanOrEqual(t.to);
        expect(t.tips.length + t.more).toBe(items.find((i) => i.id === t.id)!.receipts);
        for (const [x, y] of t.tips) expect(Math.abs(Math.hypot(x, y) - R)).toBeLessThan(.2); // all tips on one circle
      }
      expect(last).toBeLessThan(TAU); if (trees.length) expect(trees[0].from).toBeGreaterThan(0); // the top stays free for the names
      // every tip has room: no two at one place, at least `step` px apart along the circle (minus rounding)
      const tips = trees.flatMap((t) => t.tips.map(([x, y]) => angle(x, y)));
      for (let i = 1; i < tips.length; i++) expect((tips[i] - tips[i - 1]) * R).toBeGreaterThan(g.step - .25);
      if (count <= 124) expect(g.step).toBeGreaterThanOrEqual(1.7);
      // nothing crosses: each tree stays in its own wedge (beyond the hour's branch), each hour in its own
      const hours = new Map<number, [number, number]>();
      for (const t of trees) {
        for (const d of [t.branch, ...t.twigs]) for (const [x, y] of points(d)) {
          expect(Math.hypot(x, y)).toBeLessThanOrEqual(R + .3); expect(Math.hypot(x, y)).toBeGreaterThanOrEqual(hub - .3);
        }
        for (const d of t.twigs) for (const [x, y] of points(d)) { const a = angle(x, y); expect(a).toBeGreaterThanOrEqual(t.from - .002); expect(a).toBeLessThanOrEqual(t.to + .002); }
        const as = paths(t).flatMap(points).map(([x, y]) => angle(x, y)), h = hours.get(t.hour) ?? [Infinity, -Infinity];
        hours.set(t.hour, [Math.min(h[0], ...as), Math.max(h[1], ...as)]);
      }
      const spans = [...hours.values()].sort((a, b) => a[0] - b[0]);
      for (let i = 1; i < spans.length; i++) expect(spans[i][0]).toBeGreaterThan(spans[i - 1][1]);
      // lines never wider than .55 of the room between tips: 1.5 px hour lines only when there is room for them
      if (count === 1440) { expect(g.cap).toBe(1); expect(g.step).toBeGreaterThan(.3); }
    }
  });

  it('a batch of 400 receipts: 16 tips drawn, the rest counted, a binary tree', () => {
    const { trees } = dayTree([item(1, 600, 400)], 398);
    expect(trees[0].tips).toHaveLength(16); expect(trees[0].more).toBe(384);
    expect(trees[0].twigs).toHaveLength(2 * 16 - 2); // two twigs for every pair
    const one = dayTree([item(2, 600, 1)], 398).trees[0];
    expect(one.tips).toHaveLength(1); expect(one.twigs).toHaveLength(1);
  });

  it('an hour without a batch has no branch; batches of one hour share one', () => {
    const { trees } = dayTree([item(1, 20.5 * 3600, 2), item(2, 20.5 * 3600 - 60, 3), item(3, 100, 1)], 398);
    expect(new Set(trees.map((t) => t.trunk)).size).toBe(2);
    expect(trees[0].trunk).toBe(trees[1].trunk);
    expect(trees.map((t) => t.hour)).toEqual([20, 20, 0]);
  });

  it('nearest picks the batch by angle', () => {
    const { trees } = dayTree(day(24), 398);
    for (const t of [trees[0], trees[7], trees.at(-1)!]) expect(nearest(trees, t.dot[0] * 2, t.dot[1] * 2).id).toBe(t.id);
  });

  it('names around the circle: newest is "now", none touch another', () => {
    const g = dayTree(day(124), 398, { names: names() });
    expect(g.names.map((m) => m.text)).toContain('now'); expect(g.names.map((m) => m.text)).toContain('24h');
    for (const a of g.names) for (const b of g.names) if (a !== b) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(36);
  });

  it('widens to 3 or 7 days when the last 24 h has no receipt batch', () => {
    expect(spanFor(3600)).toBe(DAY); expect(spanFor(DAY)).toBe(DAY);
    expect(spanFor(DAY + 1)).toBe(3 * DAY); expect(spanFor(4 * DAY)).toBe(7 * DAY);
    expect(spanFor(30 * DAY)).toBe(7 * DAY); expect(spanFor(undefined)).toBe(7 * DAY);
    expect([DAY, 3 * DAY, 7 * DAY].map(spanName)).toEqual(['24 hours', '3 days', '7 days']);
    expect(names(3 * DAY)).toEqual([[3 * DAY, '3d'], [2 * DAY, '2d'], [DAY, '1d'], [0, 'now']]);
    const g = dayTree([item(1, 2.5 * DAY, 4), item(2, 2 * DAY, 2)], 398, { span: 3 * DAY, names: names(3 * DAY) });
    expect(g.trees).toHaveLength(2); expect(g.names.map((m) => m.text)).toEqual(['now', '3d', '2d']);
    expect(dayTree([item(1, 2 * DAY, 4)], 398).trees).toHaveLength(0); // outside 24 h
  });

  it('times read the same everywhere', () => {
    expect([5, 60, 3599, 3600, 90_000, 200_000].map(ago)).toEqual(['just now', '1 min ago', '59 min ago', '1 h 0 min ago', '1 day ago', '2 days ago']);
    expect(utc(1766281000)).toBe('21 Dec 2025, 01:36 UTC');
  });
});
