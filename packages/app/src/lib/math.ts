// U-math: formulas in answers. Temml turns TeX into a tree of MathML nodes on this device (loaded only when an answer
// has a formula); ui/Math.tsx renders that tree as VNodes. Only the element names, attributes and style properties
// listed here pass; anything else makes the formula fall back to its source text. Colours are dropped: an answer must
// not be able to hide text by colouring it like the background. Links, images, ids and raw HTML are never allowed.
import { MATH_TAGS } from './mathTags.ts';

export type MathTree = string | { tag: string; attrs: Record<string, string>; style: Record<string, string>; c: MathTree[] };

const ATTRS = new Set(['display', 'displaystyle', 'scriptlevel', 'mathvariant', 'form', 'fence', 'separator', 'stretchy', 'symmetric', 'largeop', 'movablelimits',
  'accent', 'accentunder', 'lspace', 'rspace', 'minsize', 'maxsize', 'width', 'height', 'depth', 'voffset', 'linethickness', 'columnspan', 'rowspan', 'columnalign']);
const STYLE = /^(padding|border|textAlign|width|height|minWidth|marginLeft|marginRight|verticalAlign|fontSize|fontWeight|fontStyle|mathDepth|mathStyle|mathShift|display)([A-Z][A-Za-z]*)?$/;
const MAX_TEX = 4000, MAX_NODES = 4000;

/** Is this text between math delimiters really a formula? Prices, shell variables and escaped brackets are not. */
export function looksMath(t: string): boolean {
  if (!t.trim() || t.length > MAX_TEX) return false;
  let depth = 0;
  for (const ch of t) { if (ch === '(') depth++; else if (ch === ')' && --depth < 0 && !/[\\[\]]/.test(t)) return false; }
  if (depth > 0 && !/[\\[\]]/.test(t)) return false;
  return /[\\^_{}=<>+]/.test(t) || !/[A-Za-z]{3,}/.test(t);
}

const camel = (k: string) => k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

/** Temml's node tree, reduced to what r0 renders. Throws on anything unexpected. */
export function clean(node: any, budget = { n: MAX_NODES }): MathTree[] {
  if (--budget.n < 0) throw new Error('formula too large');
  if (typeof node?.text === 'string' && node.type === undefined) return [node.text];
  const kids = (node.children ?? []).flatMap((x: any) => clean(x, budget));
  if (node.type === undefined) { if (!Array.isArray(node.children)) throw new Error('unexpected node'); return kids; } // a fragment
  const tag = String(node.type);
  if (!MATH_TAGS.has(tag)) throw new Error(`unexpected element ${tag}`);
  const attrs: Record<string, string> = {}, style: Record<string, string> = {};
  for (const [k, v] of Object.entries(node.attributes ?? {})) if (ATTRS.has(k)) attrs[k] = String(v);
  const cls = (node.classes ?? []).filter((c: any) => typeof c === 'string' && /^tml-[a-z-]+$/.test(c));
  if (cls.length) attrs.class = cls.join(' ');
  for (const [k, v] of Object.entries(node.style ?? {})) { const p = camel(k), s = String(v); if (STYLE.test(p) && /^[-\w .%#]*$/.test(s) && !/(^|\s)-/.test(s)) style[p] = s; }
  return [{ tag, attrs, style, c: kids }];
}

type Temml = { __renderToMathMLTree(tex: string, o: object): any };
let temml: Temml | undefined;
let loading: Promise<Temml> | undefined;
export const mathReady = () => !!temml;
export function loadMath(): Promise<Temml> {
  return (loading ??= import('temml').then((m: any) => (temml = m.default as Temml)).catch((e) => { loading = undefined; throw e; }));
}
/** The formula's tree, or undefined when it cannot be read (then the source is shown). Call after loadMath. */
export function mathTree(tex: string, display: boolean): MathTree | undefined {
  if (!temml || tex.length > MAX_TEX) return undefined;
  try {
    const [t] = clean(temml.__renderToMathMLTree(tex, { displayMode: display, throwOnError: true, trust: false, maxExpand: 200, maxSize: [20, 20], macros: {} }));
    return typeof t === 'object' && t.tag === 'math' ? t : undefined;
  } catch { return undefined; }
}
