// Geometry of the "roots" timeline: where each batch sits on the chain line and how its Merkle tree grows below it.
// Pure functions (no DOM), so the drawing can be tested. Each tree has the shape of the real tree for its number of
// receipts (neighbours are paired, an odd one moves up a level); small bends come from the batch's own root hash.

export const DAY = 86_400;
/** The time spans the line can show: 24 h, or wider when the last 24 h has no receipt batch (X1-empty). */
export const SPANS = [DAY, 3 * DAY, 7 * DAY];
/** The smallest span that holds the newest receipt batch (its age in seconds), at most 7 days. */
export const spanFor = (newestAge: number | undefined) => SPANS.find((s) => newestAge !== undefined && newestAge <= s) ?? SPANS.at(-1)!;
export const spanName = (span: number) => (span <= DAY ? '24 hours' : `${Math.round(span / DAY)} days`);
export const ticks = (span = DAY): [number, string][] => span > DAY
  ? [...Array.from({ length: Math.round(span / DAY) }, (_, i): [number, string] => [span - i * DAY, `${Math.round(span / DAY) - i}d`]), [0, 'now']]
  : [[DAY, '24h'], [6 * 3600, '6h'], [3600, '1h'], [600, '10min'], [0, 'now']];
export const TICKS = ticks(DAY);
/** 0 (span ago) .. 1 (now). 24 h: logarithmic, the last minutes get as much room as the hours before them. Wider
 * spans are even (one day = one day), or batches a few days old would all sit at the left edge. */
export const place = (age: number, span = DAY) => {
  const a = Math.min(span, Math.max(0, age));
  return span > DAY ? 1 - a / span : 1 - Math.log1p(a / 240) / Math.log1p(span / 240);
};

export interface Item { id: number; age: number; receipts: number; root: string; keyLog: boolean }
export interface Line { d: string; level: number }
export interface Tree { id: number; x: number; cx: number; w: number; lines: Line[]; tips: [number, number][]; extra: number; bottom: number }

/** Column centres as close to where they want to be as the space allows, never overlapping, in the same order. */
export function spread(want: number[], widths: number[], min: number, max: number): number[] {
  const total = widths.reduce((a, b) => a + b, 0), k = total > max - min ? (max - min) / total : 1;
  const w = widths.map((x) => x * k), out: number[] = [];
  let edge = min;
  want.forEach((x, i) => { out[i] = Math.max(edge + w[i] / 2, x); edge = out[i] + w[i] / 2; });
  edge = max;
  for (let i = out.length - 1; i >= 0; i--) { out[i] = Math.min(out[i], edge - w[i] / 2); edge = out[i] - w[i] / 2; }
  return out;
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const bend = (x0: number, y0: number, x1: number, y1: number, k: number) =>
  `M${r1(x0)} ${r1(y0)}C${r1(x0 + k)} ${r1(y0 + (y1 - y0) * 0.55)} ${r1(x1 - k)} ${r1(y1 - (y1 - y0) * 0.5)} ${r1(x1)} ${r1(y1)}`;

export function layout(items: Item[], width: number, o: { pad: number; line: number; span?: number }): { x: Map<number, number>; trees: Tree[] } {
  const usable = width - 2 * o.pad, small = width < 600;
  const xOf = (age: number) => o.pad + place(age, o.span) * usable;
  const x = new Map(items.map((i) => [i.id, xOf(i.age)]));
  const list = items.filter((i) => !i.keyLog && i.receipts > 0).sort((a, b) => b.age - a.age || a.id - b.id);
  // Fewer tips per tree when many trees share the line.
  let cap = small ? 6 : 10;
  const gap = small ? 9 : 13, minW = small ? 15 : 24;
  const widthOf = (n: number) => Math.max(minW, Math.min(cap, n) * gap + (n > cap ? 10 : 4));
  while (cap > 1 && list.reduce((a, i) => a + widthOf(i.receipts), 0) > usable) cap--;
  const widths = list.map((i) => widthOf(i.receipts)), total = widths.reduce((a, b) => a + b, 0), k = Math.min(1, usable / Math.max(1, total));
  const cx = spread(list.map((i) => x.get(i.id)!), widths, o.pad, width - o.pad);
  const trees = list.map((it, n): Tree => {
    const tipsN = Math.min(cap, it.receipts), w = widths[n] * k, nib = (j: number) => parseInt(it.root[2 + (j % 64)], 16) / 15;
    const step = small ? 26 : 32, trunk = small ? 46 : 54;
    const depth = Math.ceil(Math.log2(Math.max(1, tipsN)));
    const top = o.line + trunk + nib(0) * 16, tipY = top + depth * step + 14;
    type N = { x: number; y: number; kids: N[] };
    let level: N[] = Array.from({ length: tipsN }, (_, j) => ({ x: cx[n] + (j - (tipsN - 1) / 2) * gap * k, y: tipY + nib(j + 1) * 22, kids: [] }));
    const tips = level.map((p): [number, number] => [r1(p.x), r1(p.y)]);
    for (let up = 1; level.length > 1; up++) {
      const next: N[] = [];
      for (let j = 0; j < level.length; j += 2) next.push(j + 1 === level.length ? level[j] : { x: (level[j].x + level[j + 1].x) / 2, y: top + (depth - up) * step, kids: [level[j], level[j + 1]] });
      level = next;
    }
    const lines: Line[] = [], root = level[0], x0 = x.get(it.id)!;
    lines.push({ d: bend(x0, o.line, root.x, root.y, 0), level: 0 });
    const walk = (p: N, l: number) => p.kids.forEach((c, j) => { lines.push({ d: bend(p.x, p.y, c.x, c.y, (nib(l * 7 + j) - 0.5) * 6 * k), level: l }); walk(c, l + 1); });
    walk(root, 1);
    return { id: it.id, x: r1(x0), cx: r1(cx[n]), w: r1(w), lines, tips, extra: it.receipts - tipsN, bottom: r1(Math.max(...tips.map((t) => t[1]))) };
  });
  return { x, trees };
}
