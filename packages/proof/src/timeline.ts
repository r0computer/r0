// Draws the "roots" timeline as SVG from the geometry in roots.ts, and plays the shown span again.
import { layout, place, ticks, spanName, DAY, type Item } from './roots.ts';

const NS = 'http://www.w3.org/2000/svg';
export function s(tag: string, attrs: Record<string, string | number> = {}, ...kids: (Element | string)[]): SVGElement {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  e.append(...kids);
  return e;
}
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export class Timeline {
  private items: Item[] = [];
  private newest = -1;
  private picked = -1;
  private known = new Set<number>();
  private playing = 0;
  private width = 0;
  private growing = 0;
  private later = 0;
  private span = DAY;
  constructor(private box: HTMLElement, private onPick: (id: number) => void, private onPlay: (on: boolean) => void) {
    new ResizeObserver(() => { const w = Math.round(this.box.clientWidth); if (w >= 280 && w !== this.width) { this.stop(); this.draw(); } }).observe(box);
  }

  /** items: everything within `span` seconds, with its age now. New ones (not seen before) grow in. */
  update(items: Item[], newest: number, picked: number, first: boolean, span = DAY) {
    if (span !== this.span) { this.span = span; first = true; }
    const fresh = new Set(first ? items.map((i) => i.id) : items.filter((i) => !this.known.has(i.id)).map((i) => i.id));
    items.forEach((i) => this.known.add(i.id));
    this.items = items; this.newest = newest; this.picked = picked;
    if (this.playing) return;
    // A redraw would cut the growth short: while batches grow, only another new batch redraws; the rest waits.
    const left = this.growing - performance.now();
    if (fresh.size) { this.growing = performance.now() + 1600; clearTimeout(this.later); this.draw(fresh); }
    else if (left > 0) { clearTimeout(this.later); this.later = setTimeout(() => { if (!this.playing) this.draw(); }, left) as unknown as number; }
    else this.draw();
  }
  pick(id: number) { this.picked = id; this.box.querySelectorAll('.tree').forEach((t) => t.classList.toggle('on', (t as SVGElement).dataset.id === String(id))); }

  private draw(fresh: Set<number> = new Set()) {
    const w = this.width = Math.max(280, Math.round(this.box.clientWidth)), small = w < 600, pad = small ? 20 : 24, line = 44;
    const span = this.span, { x, trees } = layout(this.items, w, { pad, line, span });
    const h = Math.max(small ? 250 : 290, ...trees.map((t) => t.bottom + 30));
    const svg = s('svg', { viewBox: `0 0 ${w} ${h}`, height: h, role: 'group', 'aria-label': `${trees.length} receipt batches in the last ${spanName(span)}` });
    const right = w - pad;
    svg.append(s('line', { class: 'axis', x1: 0, x2: right, y1: line, y2: line }));
    for (const [age, label] of ticks(span)) {
      const tx = pad + place(age, span) * (w - 2 * pad);
      svg.append(s('line', { class: 'tick', x1: tx, x2: tx, y1: line - 8, y2: line }),
        s('text', { x: tx, y: line - 16, 'text-anchor': age === 0 ? 'end' : age === span ? 'start' : 'middle', 'aria-hidden': 'true' }, label));
    }
    for (const i of this.items) if (i.keyLog) svg.append(s('rect', { class: 'keylog', x: x.get(i.id)! - 3, y: line - 3, width: 6, height: 6 }, s('title', {}, 'Key log update (not receipts)')));
    for (const t of trees) {
      const it = this.items.find((i) => i.id === t.id)!;
      const g = s('g', { class: `tree${t.id === this.newest ? ' new' : ''}${t.id === this.picked ? ' on' : ''}${fresh.has(t.id) ? ' grow' : ''}`, role: 'button', tabindex: 0, 'data-id': t.id, 'data-x': t.x, 'aria-label': `Batch ${t.id}, ${it.receipts} ${it.receipts === 1 ? 'receipt' : 'receipts'}` });
      g.append(s('rect', { class: 'hit', x: t.cx - t.w / 2, y: line + 8, width: t.w, height: t.bottom + 24 - line - 8, rx: 4 }));
      for (const l of t.lines) g.append(s('path', { d: l.d, class: `l${Math.min(4, l.level)}`, pathLength: 1 }));
      for (const [cx, cy] of t.tips) g.append(s('circle', { class: 'tip', cx, cy, r: small ? 1.6 : 2 }));
      g.append(s('circle', { class: 'dot', cx: t.x, cy: line, r: 3.5 }));
      if (t.extra > 0 && t.w >= 24) g.append(s('text', { x: t.cx, y: t.bottom + 18, 'text-anchor': 'middle' }, `+${t.extra}`));
      const go = () => { this.pick(t.id); this.onPick(t.id); };
      g.addEventListener('click', go);
      g.addEventListener('keydown', (e) => { const k = (e as KeyboardEvent).key; if (k === 'Enter' || k === ' ') { e.preventDefault(); go(); } });
      svg.append(g);
    }
    if (!trees.length) svg.append(s('text', { x: w / 2, y: line + 90, 'text-anchor': 'middle' }, `No receipt batch in the last ${spanName(span)}`));
    svg.append(s('circle', { class: 'head', cx: right, cy: line, r: 3 }));
    // Keep the keyboard where it was when the drawing is replaced.
    const focused = (document.activeElement as SVGElement | null)?.closest?.('.tree') as SVGElement | null;
    const id = focused && this.box.contains(focused) ? focused.dataset.id : undefined;
    this.box.replaceChildren(svg);
    if (id !== undefined) (this.box.querySelector(`.tree[data-id="${id}"]`) as SVGElement | null)?.focus({ preventScroll: true });
  }

  stop() { if (this.playing) { cancelAnimationFrame(this.playing); clearTimeout(this.playing); this.playing = 0; this.onPlay(false); } }

  /** Walks along the line from the start of the span to now; each batch grows when the walk reaches it. */
  replay() {
    this.stop(); clearTimeout(this.later); this.growing = 0; this.draw();
    const trees = [...this.box.querySelectorAll<SVGElement>('.tree')].sort((a, b) => Number(a.dataset.x) - Number(b.dataset.x));
    if (!trees.length) return;
    trees.forEach((t) => t.classList.add('wait'));
    const show = (t: SVGElement) => { t.classList.remove('wait'); t.classList.add('grow'); };
    this.onPlay(true);
    const done = () => { this.playing = 0; this.onPlay(false); };
    if (still()) { // no movement: the batches appear one after another
      const next = () => { const t = trees.shift(); if (!t) return done(); show(t); this.playing = setTimeout(next, 400) as unknown as number; };
      return next();
    }
    const svg = this.box.querySelector('svg')!, small = this.width < 600, pad = small ? 20 : 24, bar = s('line', { class: 'play', y1: 32, y2: 56 });
    svg.append(bar);
    const t0 = performance.now(), T = 7000;
    let last = 0;
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / T), x = pad + p * (this.width - 2 * pad);
      bar.setAttribute('x1', String(x)); bar.setAttribute('x2', String(x));
      // Batches stored within seconds of each other share one point: they still grow one by one.
      if (trees.length && Number(trees[0].dataset.x) <= x && (t - last > 90 || p === 1)) { show(trees.shift()!); last = t; }
      if (p < 1 || trees.length) this.playing = requestAnimationFrame(step);
      else { bar.remove(); done(); }
    };
    this.playing = requestAnimationFrame(step);
  }
}
