// PROOF-tree: draws the shown span as one round tree (geometry in dayTree.ts), picks a batch by angle, moves the tree
// when a new batch comes and plays the span again. All quiet lines are a few paths, so 1,440 batches stay quick.
import { dayTree, nearest, names, polar, spanName, DAY, type Item, type Twig } from './roots.ts';

const NS = 'http://www.w3.org/2000/svg';
export function s(tag: string, attrs: Record<string, string | number> = {}, ...kids: (Element | string)[]): SVGElement {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  e.append(...kids);
  return e;
}
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const n = (x: number) => x.toLocaleString('en-US');
const TAU = 2 * Math.PI, MOVE = 600, GROW = 1400, PLAY = 7000, LAG = .5;
const NUM = /-?\d+(?:\.\d+)?/g;
/** The same path a share p of the way between two shapes with the same commands; another shape: the new one. */
function mix(a: string | undefined, b: string, p: number) {
  if (p >= 1 || !a || a === b) return b;
  const x = a.match(NUM), y = b.match(NUM);
  if (!x || !y || x.length !== y.length) return b;
  let i = 0;
  return b.replace(NUM, () => { const v = +x[i] + (+y[i] - +x[i]) * p; i++; return String(Math.round(v * 10) / 10); });
}
const dot = ([x, y]: [number, number]) => `M${x} ${y}h0`; // a round cap on a line of length 0: a dot of the line's width
interface Shape { trunk: string; branch: string; twigs: string; dot: string; tips: string }
const shapeOf = (t: Twig): Shape => ({ trunk: t.trunk, branch: t.branch, twigs: t.twigs.join(''), dot: dot(t.dot), tips: t.tips.map(dot).join('') });

export class Timeline {
  private items: Item[] = [];
  private newest = -1;
  private picked = -1;
  private span = DAY;
  private known = new Set<number>();
  private size = 0;
  private geo: ReturnType<typeof dayTree> = dayTree([], 360);
  private shapes = new Map<number, Shape>();
  private anim = 0;
  private playing = 0;
  private svg: SVGSVGElement;
  private body: SVGElement;
  private quiet: Record<'hours' | 'batches' | 'merkle' | 'dots' | 'tips', SVGElement>;
  private hl: SVGElement;
  private ring: SVGElement;
  private words: SVGElement;
  private count: SVGElement;
  private countWord: SVGElement;
  private empty: SVGElement;
  private clip: SVGElement;
  private hand: SVGElement;
  constructor(private box: HTMLElement, private onPick: (id: number) => void, private onPlay: (on: boolean) => void) {
    const p = (cls: string) => s('path', { class: cls, d: '' });
    this.quiet = { hours: p('q-hour'), batches: p('q-batch'), merkle: p('q-merkle'), dots: p('q-dot'), tips: p('q-tip') };
    this.clip = s('path', { d: '' });
    this.body = s('g', { class: 'body' }, s('g', { class: 'quiet' }, ...Object.values(this.quiet)), this.hl = s('g', { class: 'hls' }));
    this.svg = s('svg', { role: 'group', tabindex: 0, 'aria-keyshortcuts': 'ArrowLeft ArrowRight Home End' },
      s('defs', {}, s('clipPath', { id: 'tree-clip' }, this.clip)),
      this.ring = s('circle', { class: 'ring', cx: 0, cy: 0, r: 1 }), this.body, this.words = s('g', { class: 'words', 'aria-hidden': 'true' }),
      this.count = s('text', { class: 'count', 'text-anchor': 'middle', 'aria-hidden': 'true' }), this.countWord = s('text', { class: 'count-word', 'text-anchor': 'middle', 'aria-hidden': 'true' }, 'receipts'),
      this.empty = s('text', { class: 'empty-line', 'text-anchor': 'middle' }), this.hand = s('line', { class: 'hand', x1: 0, y1: 0, x2: 0, y2: 0, visibility: 'hidden' })) as SVGSVGElement;
    box.replaceChildren(this.svg);
    this.svg.addEventListener('click', (e) => {
      const t = this.geo.trees;
      if (!t.length) return;
      const r = this.svg.getBoundingClientRect(), k = this.size / r.width;
      this.choose(nearest(t, (e.clientX - r.left) * k - this.size / 2, (e.clientY - r.top) * k - this.size / 2).id);
    });
    this.svg.addEventListener('keydown', (e) => {
      const d = ({ ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1, Home: -Infinity, End: Infinity } as Record<string, number>)[e.key];
      if (d === undefined) return;
      e.preventDefault(); this.move(d);
    });
    new ResizeObserver(() => {
      const w = Math.min(600, Math.floor(this.box.clientWidth));
      if (w >= 200 && w !== this.size) { this.size = w; this.stop(); this.render(); }
    }).observe(box);
  }

  /** items: everything within `span` seconds, with its age now. A new receipt batch moves the tree and grows in. */
  update(items: Item[], newest: number, picked: number, first: boolean, span = DAY) {
    if (span !== this.span) { this.span = span; first = true; }
    const fresh = new Set(first ? [] : items.filter((i) => !this.known.has(i.id) && !i.keyLog && i.receipts > 0).map((i) => i.id));
    items.forEach((i) => this.known.add(i.id));
    this.items = items; this.newest = newest; this.picked = picked;
    if (this.playing || !this.size) return;          // drawn when the replay ends / once the box has a size
    if (fresh.size && !still()) this.grow(fresh);
    else if (!this.anim) this.render();               // a running move ends with a drawing of the newest state
  }

  /** The batches in time order, oldest first, as drawn. */
  order() { return this.geo.trees.map((t) => t.id); }
  /** Whether there is an older (-1) or newer (1) batch than the picked one. */
  can(d: number) { const o = this.order(), i = o.indexOf(this.picked); return i >= 0 && (d < 0 ? i > 0 : i < o.length - 1); }
  move(d: number) {
    const o = this.order();
    if (!o.length) return;
    const i = o.indexOf(this.picked), j = Math.max(0, Math.min(o.length - 1, (i < 0 ? o.length - 1 : i) + (Number.isFinite(d) ? d : d * o.length)));
    if (o[j] !== this.picked) this.choose(o[j]);
  }
  pick(id: number) { this.picked = id; this.marks(false); }
  private choose(id: number) { this.pick(id); this.onPick(id); }

  private compute() {
    this.geo = dayTree(this.items, this.size, { span: this.span, names: names(this.span) });
    this.shapes = new Map(this.geo.trees.map((t) => [t.id, shapeOf(t)]));
  }

  /** The whole drawing for the current state, without motion. */
  private render() {
    cancelAnimationFrame(this.anim); this.anim = 0;
    this.compute(); this.frame(); this.frameStatic(); this.marks(false);
  }

  /** Quiet lines: one path per kind. `from` and p: the shapes before a new batch, a share p of the way to now. */
  private frame(p = 1, from?: Map<number, Shape>, hide?: Set<number>) {
    const seen = new Set<number>();
    let hours = '', batches = '', merkle = '', dots = '', tips = '';
    for (const t of this.geo.trees) {
      if (hide?.has(t.id)) continue;
      const a = from?.get(t.id), b = this.shapes.get(t.id)!;
      if (!seen.has(t.hour)) { seen.add(t.hour); hours += mix(a?.trunk, b.trunk, p); }
      batches += mix(a?.branch, b.branch, p); merkle += mix(a?.twigs, b.twigs, p);
      dots += mix(a?.dot, b.dot, p); tips += mix(a?.tips, b.tips, p);
    }
    const q = this.quiet;
    q.hours.setAttribute('d', hours); q.batches.setAttribute('d', batches); q.merkle.setAttribute('d', merkle);
    q.dots.setAttribute('d', this.geo.trees.length > 400 ? '' : dots); q.tips.setAttribute('d', tips);
  }

  /** What changes only with the size or the data: widths, ring, words, the number in the middle, the label. */
  private frameStatic() {
    const S = this.size, small = S < 480, { R, hub, step, trees } = this.geo, w = (x: number) => String(Math.min(x, .55 * step));
    this.svg.setAttribute('viewBox', `${-S / 2} ${-S / 2} ${S} ${S}`); this.svg.setAttribute('width', String(S)); this.svg.setAttribute('height', String(S));
    const q = this.quiet;
    q.hours.setAttribute('stroke-width', w(1.5)); q.batches.setAttribute('stroke-width', w(1.1)); q.merkle.setAttribute('stroke-width', w(.8));
    q.dots.setAttribute('stroke-width', String(2 * (small ? 1.5 : 2))); q.tips.setAttribute('stroke-width', String(2 * Math.min(small ? 1.2 : 1.7, .55 * step))); // tips never touch
    this.ring.setAttribute('r', String(hub));
    this.words.replaceChildren(...this.geo.names.map((m) => s('text', { x: m.x, y: m.y, 'text-anchor': 'middle', 'dominant-baseline': 'central', class: m.text === 'now' ? 'now' : '' }, m.text)));
    const total = trees.reduce((a, t) => a + (this.items.find((i) => i.id === t.id)?.receipts ?? 0), 0), text = n(total), digits = String(total).length;
    const size = (small ? 30 : 40) * Math.min(1, 4.2 / digits);
    this.count.textContent = text; (this.count as SVGTextElement).style.fontSize = `${Math.round(size)}px`; // the page's text rule would win over an attribute
    this.count.setAttribute('y', String(Math.round(size * .35 - 6))); this.countWord.setAttribute('y', String(Math.round(size * .35 + 12)));
    this.empty.textContent = trees.length ? '' : `No receipt batch in the last ${spanName(this.span)}`;
    this.empty.setAttribute('y', String(Math.round(R * .62)));
    this.svg.setAttribute('aria-label', `${n(trees.length)} receipt ${trees.length === 1 ? 'batch' : 'batches'} with ${n(total)} ${total === 1 ? 'receipt' : 'receipts'} in the last ${spanName(this.span)}`);
    Object.assign(this.svg.dataset, { batches: trees.length, receipts: total, cap: this.geo.cap });
  }

  /** The newest batch in green and a picked one in white, from the ring to the tips; the rest quieter. */
  private marks(grow: boolean) {
    const one = (t: Twig, cls: string) => {
      const sh = this.shapes.get(t.id)!;
      return s('g', { class: `hl ${cls}${grow ? ' grow' : ''}`, 'data-id': t.id },
        s('path', { class: 'h-trunk', d: sh.trunk, pathLength: 1 }), s('path', { class: 'h-branch', d: sh.branch, pathLength: 1 }),
        ...t.twigs.map((d) => s('path', { class: 'h-twig', d, pathLength: 1 })),
        s('path', { class: 'h-dot', d: sh.dot, 'stroke-width': this.size < 480 ? 3 : 4 }), s('path', { class: 'h-tip', d: sh.tips, 'stroke-width': this.size < 480 ? 2.4 : 3.4 }));
    };
    const trees = this.geo.trees, nw = trees.find((t) => t.id === this.newest), pk = this.picked !== this.newest ? trees.find((t) => t.id === this.picked) : undefined;
    this.hl.replaceChildren(...(nw ? [one(nw, 'new')] : []), ...(pk ? [one(pk, 'pick')] : []));
    this.svg.classList.toggle('dim', !!pk);
    Object.assign(this.svg.dataset, { newest: nw?.id ?? '', picked: this.picked });
  }

  /** A new batch: the tree moves to its new angles, the new branch grows in green from the ring. */
  private grow(fresh: Set<number>) {
    cancelAnimationFrame(this.anim);
    const from = this.shapes, t0 = performance.now();
    this.compute(); this.frameStatic(); this.marks(true);
    let moved = false;
    const go = (t: number) => {
      const k = Math.min(1, (t - t0) / MOVE);
      if (!moved) this.frame(1 - (1 - k) ** 3, from, fresh);
      moved = k === 1;
      if (t - t0 < GROW) this.anim = requestAnimationFrame(go);
      else { this.anim = 0; this.render(); }
    };
    this.frame(0, from, fresh);
    this.anim = requestAnimationFrame(go);
  }

  stop() {
    if (!this.playing) return;
    cancelAnimationFrame(this.playing); clearTimeout(this.playing); this.playing = 0;
    this.body.removeAttribute('clip-path'); this.hand.setAttribute('visibility', 'hidden'); this.svg.classList.remove('playing');
    this.onPlay(false);
    this.render();
  }

  /** A hand goes round once and each branch grows as it passes; with reduced motion the tree comes hour by hour. */
  replay() {
    this.stop(); this.render();
    const trees = this.geo.trees, rIn = this.geo.hub - 1, rOut = this.size / 2;
    if (!trees.length) return;
    this.body.setAttribute('clip-path', 'url(#tree-clip)'); this.svg.classList.add('playing');
    this.onPlay(true);
    const shape = (end: number, r: (a: number) => number) => {
      let d = 'M0 0';
      for (let a = 0; a < end; a += .02) d += `L${polar(r(a), a).join(' ')}`;
      this.clip.setAttribute('d', `${d}L${polar(r(end), end).join(' ')}Z`);
    };
    if (still()) {
      const ends: number[] = [];
      trees.forEach((t, i) => { if (i === trees.length - 1 || trees[i + 1].hour !== t.hour) ends.push(t.to); });
      let k = 0;
      const next = () => {
        if (k === ends.length) { this.playing = setTimeout(() => this.stop(), 400) as unknown as number; return; }
        shape(ends[k++], () => rOut); this.playing = setTimeout(next, 400) as unknown as number;
      };
      shape(0, () => rOut); return next();
    }
    const t0 = performance.now();
    this.hand.setAttribute('visibility', 'visible');
    const go = (t: number) => {
      const A = (t - t0) / PLAY * TAU, end = Math.min(A, TAU);
      shape(end, (a) => rIn + (rOut - rIn) * Math.min(1, Math.max(0, (A - a) / LAG)));
      if (A <= TAU) { const [x1, y1] = polar(rIn, A), [x2, y2] = polar(this.geo.R + 4, A); Object.entries({ x1, y1, x2, y2 }).forEach(([k, v]) => this.hand.setAttribute(k, String(v))); }
      else this.hand.setAttribute('visibility', 'hidden');
      if (A < TAU + LAG) this.playing = requestAnimationFrame(go);
      else { this.playing = -1; this.stop(); }
    };
    shape(0, () => rIn);
    this.playing = requestAnimationFrame(go);
  }
}
