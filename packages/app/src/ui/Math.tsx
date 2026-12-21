// U-math: a formula as native MathML, built from an allowlisted tree (lib/math.ts), never from markup. Until the
// renderer is loaded, or when a formula cannot be read, its source is shown as it came.
import { h } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { loadMath, mathReady, mathTree, type MathTree } from '../lib/math.ts';

const node = (t: MathTree, i: number): any => (typeof t === 'string' ? t : h(t.tag as any, { key: i, ...t.attrs, ...(Object.keys(t.style).length ? { style: t.style } : {}) }, t.c.map(node)));

export function Formula({ tex, src, display }: { tex: string; src: string; display: boolean }) {
  const [ready, setReady] = useState(mathReady);
  useEffect(() => { let on = true; if (!ready) loadMath().then(() => { if (on) setReady(true); }).catch(() => {}); return () => { on = false; }; }, []);
  const tree = useMemo(() => (ready ? mathTree(tex, display) : undefined), [tex, display, ready]);
  if (!tree) return display ? <div class="math-src">{src}</div> : <span class="math-src">{src}</span>;
  return display ? <div class="math-block" tabIndex={0} role="group" aria-label="Formula">{node(tree, 0)}</div>
    : <span class={`math-inline ${tex.length > 40 ? 'long' : ''}`}>{node(tree, 0)}</span>;
}
