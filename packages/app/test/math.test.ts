// U-math: which text counts as a formula, what the renderer's tree may contain, and fallbacks.
import { beforeAll, describe, expect, it } from 'vitest';
import { parseInline, parseMarkdown } from '../src/lib/markdown.ts';
import { clean, loadMath, mathTree, type MathTree } from '../src/lib/math.ts';
import { MATH_TAGS, MATHML_NS } from '../src/lib/mathTags.ts';
import { classifyElement } from '../src/lib/pageWatch.ts';
import { speechText } from '../src/lib/speak.ts';

const math = (s: string) => parseInline(s).filter((x) => x.t === 'math').map((x: any) => x.v);
const text = (s: string) => parseInline(s).map((x: any) => x.v ?? '').join('');
beforeAll(async () => { await loadMath(); });

describe('finding formulas', () => {
  it('reads the four inline notations', () => {
    expect(math('a $x^2$ b \\(y_1\\) c \\[z=1\\] d $$w+1$$')).toEqual(['x^2', 'y_1', 'z=1', 'w+1']);
    expect(math('$x$, $f(x)$, $n - 1$ and $(a, b)$.')).toEqual(['x', 'f(x)', 'n - 1', '(a, b)']);
  });
  it('leaves prices, shell variables, tickers, code and escapes alone', () => {
    for (const s of ['It costs $5 to $10.', '$5-$10', 'US$5 and A$7', '$1.5M and ~$2M', 'export PATH=$HOME/bin:$PATH', '$FOO_BAR and $BAZ', '$A/$B', '$R0 and $ETH', '`$x$`', '$5-10 (or 10$)', 'only one $ here', '$ x $', 'see \\[1\\]', '\\(see the note below\\)'])
      expect(math(s), s).toEqual([]);
    expect(text('costs \\$5')).toBe('costs $5');
    expect(text('It costs $5 to $10.')).toBe('It costs $5 to $10.');
  });
  it('reads blocks over several lines, in lists, and environments', () => {
    const one = (s: string) => parseMarkdown(s).filter((b) => b.t === 'math').map((b: any) => b.v);
    expect(one('before\n$$\nx = 1\n\n+ 2\n$$\nafter')).toEqual(['x = 1\n+ 2']);
    expect(one('\\[\n- a = b\n\\]')).toEqual(['- a = b']);
    expect(one('\\begin{align*}\na &= b \\\\\nc &= d\n\\end{align*}')).toEqual(['\\begin{align*}a &= b \\\\\nc &= d\\end{align*}']);
    const li = parseMarkdown('1. first\n   \\[x^2\\]\n2. second')[0] as any;
    expect(li.items[0].map((b: any) => b.t)).toEqual(['p', 'math']);
    expect(li.items).toHaveLength(2);
  });
  it('an unfinished or stray opener stays text and swallows nothing', () => {
    const b = parseMarkdown('$$\nx = 1\n\n# Title\n\ntext');
    expect(b.map((x) => x.t)).toEqual(['p', 'h', 'p']);
  });
});

describe('rendering', () => {
  const walk = (t: MathTree, f: (x: Exclude<MathTree, string>) => void): void => { if (typeof t !== 'string') { f(t); t.c.forEach((x) => walk(x, f)); } };
  const flat = (t: MathTree): string => (typeof t === 'string' ? t : t.c.map(flat).join(''));
  it('gives allowlisted elements only', () => {
    for (const s of ['\\frac{\\sqrt[3]{x}}{\\vec{y}}', '\\begin{cases}a & x>0\\\\b & x\\le 0\\end{cases}', '\\left(\\sum_{i=1}^n \\mathbb{R}\\right)', '\\underbrace{a+b}_{n}', '\\boxed{42}', '\\text{if } x \\in \\mathcal{S}', '\\begin{aligned}a&=b\\\\&=c\\end{aligned}', '\\hat{y} \\overline{ab} \\binom{n}{k}', "f'(x)", '\\operatorname{argmax}_\\theta']) {
      const t = mathTree(s, true);
      expect(t, s).toBeDefined();
      walk(t!, (x) => { expect(MATH_TAGS.has(x.tag)).toBe(true); for (const k of Object.keys(x.attrs)) expect(k).not.toMatch(/^on|href|src|^id$|data-/); });
    }
    expect(flat(mathTree('x+1', false)!)).toBe('x+1');
  });
  it('drops colours, and refuses links, images, classes and unknown commands', () => {
    walk(mathTree('\\color{black} hidden \\textcolor{#000}{x} \\colorbox{black}{y}', false) ?? '', (x) => expect(Object.keys(x.style).join()).not.toMatch(/color|background/i));
    for (const s of ['\\href{https://a.example}{x}', '\\includegraphics{https://a.example/x.png}', '\\class{x}{y}', '\\nope', '\\frac{', '\\def\\a{\\a\\a}\\a', 'x'.repeat(5000)]) expect(mathTree(s, false), s).toBeUndefined();
    expect(() => clean({ type: 'annotation-xml', children: [] })).toThrow();
    expect(clean({ type: 'mi', attributes: { onclick: 'x', href: 'x', id: 'x' }, style: { background: 'url(x)', marginLeft: '-50em', width: 'calc(1px)' }, classes: ['sheet', 'tml-ok'], children: [] })).toEqual([{ tag: 'mi', attrs: { class: 'tml-ok' }, style: {}, c: [] }]);
  });
  it('the page watch accepts these elements in MathML only', () => {
    const el = (tagName: string, ns: string) => ({ tagName, namespaceURI: ns, getAttribute: () => null, attributes: [] }) as any;
    expect(classifyElement(el('mfrac', MATHML_NS), 'app', 'https://x')).toBeUndefined();
    expect(classifyElement(el('annotation-xml', MATHML_NS), 'app', 'https://x')).toBeDefined();
    expect(classifyElement(el('semantics', MATHML_NS), 'app', 'https://x')).toBeDefined();
    expect(classifyElement(el('mfrac', 'urn:other'), 'app', 'https://x')).toBeDefined();
    expect(classifyElement(el('math', MATHML_NS), 'body', 'https://x')).toBeDefined();
  });
  it('read aloud says that a formula was left out', () => {
    expect(speechText('So\n$$\nx^2\n$$\nand \\(n\\) costs $5')).toBe('So\n(formula left out)\nand n costs $5');
  });
});
