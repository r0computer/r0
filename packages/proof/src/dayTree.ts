// The shown span as one tree seen from above. The inner ring is the chain: one branch per hour, one per batch, then the
// batch's own Merkle tree, one tip per receipt, all tips on one circle. Batches stand in the order of time, clockwise,
// and every tip gets the same room, so no two branches can cross. Pure functions, no DOM.
export interface Item { id: number; age: number; receipts: number; root: string; keyLog: boolean }
export interface Twig { id: number; hour: number; a: number; from: number; to: number; trunk: string; branch: string; twigs: string[]; dot: [number, number]; tips: [number, number][]; more: number }
const r1 = (n: number) => Math.round(n * 10) / 10;
export const polar = (r: number, a: number): [number, number] => [r1(r * Math.sin(a)), r1(-r * Math.cos(a))];
const at = (r: number, a: number) => polar(r, a).join(' ');
const link = (r0: number, a0: number, r2: number, a2: number) => `M${at(r0, a0)}C${at((r0 + r2) / 2, a0)} ${at((r0 + r2) / 2, a2)} ${at(r2, a2)}`;
const fork = (r0: number, a0: number, r2: number, a2: number) => `M${at(r0, a0)}Q${at(r0 + (r2 - r0) * .45, a2)} ${at(r2, a2)}`;
export function dayTree(items: Item[], size: number, o: { span?: number; cap?: number; names?: [number, string][] } = {}) {
  const span = o.span ?? 86_400, R = size / 2 - 26, hub = R * .3, rHour = hub + (R - hub) * .2, rBatch = hub + (R - hub) * .5, TAU = 2 * Math.PI;
  const list = items.filter((i) => !i.keyLog && i.receipts > 0 && i.age <= span).sort((a, b) => b.age - a.age || a.id - b.id);
  const hourOf = (i: Item) => Math.min(23, Math.floor(i.age / (span / 24)));
  const gap = Math.max(.16, 46 / (R + 15)), room = TAU - gap;            // free place at the top for the first and the last name
  const between = (k: number) => (k === 0 ? 0 : hourOf(list[k]) !== hourOf(list[k - 1]) ? 1.6 : .9);  // room between batches and hours, in tips
  let cap = o.cap ?? 16;                                                  // tips drawn per batch; the box says how many there are
  const total = () => list.reduce((s, it, k) => s + Math.min(cap, it.receipts) + between(k), 0);
  while (cap > 1 && total() * 1.7 / R > room) cap--;                      // at least 1.7 px between two tips
  const u = Math.min(room / Math.max(1, total()), .35);
  let a = gap / 2 + room - u * total();                                   // few receipts: the tree starts later, the newest stays at the top
  const out: Twig[] = list.map((it, k) => {
    a += u * between(k);
    const from = a, n = Math.min(cap, it.receipts), depth = Math.ceil(Math.log2(n)); a += u * n;
    type N = { a: number; kids: N[] };
    let level: N[] = Array.from({ length: n }, (_, j) => ({ a: from + u * (j + .5), kids: [] }));
    const tips = level.map((p) => polar(R, p.a)), twigs: string[] = [];
    while (level.length > 1) { const up: N[] = []; for (let j = 0; j < level.length; j += 2) up.push(j + 1 === level.length ? level[j] : { a: (level[j].a + level[j + 1].a) / 2, kids: [level[j], level[j + 1]] }); level = up; }
    const top = level[0], rOf = (l: number) => (l ? rBatch + (R - rBatch) * (l / depth) * .86 : rBatch);
    const walk = (p: N, l: number) => p.kids.forEach((c) => { twigs.push(fork(rOf(l), p.a, c.kids.length ? rOf(l + 1) : R, c.a)); walk(c, l + 1); });
    if (n === 1) twigs.push(`M${at(rBatch, top.a)}L${at(R, top.a)}`); else walk(top, 0);
    return { id: it.id, hour: hourOf(it), a: top.a, from, to: a, trunk: '', branch: '', twigs, dot: polar(rBatch, top.a), tips, more: it.receipts - n };
  });
  for (const h of new Set(out.map((t) => t.hour))) {
    const own = out.filter((t) => t.hour === h), mid = (own[0].a + own.at(-1)!.a) / 2;
    for (const t of own) { t.trunk = `M${at(hub, mid)}L${at(rHour, mid)}`; t.branch = link(rHour, mid, rBatch, t.a); }
  }
  // Names around the circle, where that time passes between two batches; one that would touch another is left out.
  const names: { text: string; x: number; y: number; a: number }[] = [], r = R + 15;
  const put = (text: string, an: number) => { if (names.every((m) => Math.hypot(m.x - r * Math.sin(an), m.y + r * Math.cos(an)) > 36)) { const [x, y] = polar(r, an); names.push({ text, x, y, a: an }); } };
  const words = o.names ?? [[86_400, '24h'], [64_800, '18h'], [43_200, '12h'], [21_600, '6h'], [3600, '1h'], [0, 'now']];
  if (out.length) {
    put(words.at(-1)![1], out.at(-1)!.a); if (out.length > 1) put(words[0][1], out[0].a);
    for (const [age, text] of words.slice(1, -1)) { const k = list.findIndex((i) => i.age <= age); if (k > 0) put(text, (out[k - 1].to + out[k].from) / 2); }
  }
  return { R, hub, cap, step: u * R, trees: out, names };                 // step: px between two tips, lines stay thinner than .55 of it
}
/** The batch nearest to a point (from the middle of the drawing), by angle. */
export const nearest = (trees: Twig[], x: number, y: number) => { const a = (Math.atan2(x, -y) + 2 * Math.PI) % (2 * Math.PI); return trees.reduce((b, t) => (Math.abs(t.a - a) < Math.abs(b.a - a) ? t : b), trees[0]); };
