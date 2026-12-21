import { describe, it, expect } from 'vitest';
import { parseMarkdown, parseInline, safeHref, type Block, type Inline } from '../src/lib/markdown.ts';
import { highlight } from '../src/lib/highlight.ts';

const text = (n: Inline[]): string => n.map((x) => (x.t === 'text' || x.t === 'code' ? x.v : x.t === 'math' ? x.src : x.t === 'br' ? '\n' : text(x.c))).join('');
const links = (bs: Block[]): string[] => JSON.stringify(bs).match(/"href":"[^"]*"/g)?.map((s) => s.slice(8, -1)) ?? [];

describe('markdown: structure', () => {
  it('headings, paragraphs, hr, quotes', () => {
    const b = parseMarkdown('# Title\n\nHello **bold** and *em*.\nnext line\n\n---\n\n> quoted\n> more');
    expect(b.map((x) => x.t)).toEqual(['h', 'p', 'hr', 'quote']);
    expect((b[0] as any).level).toBe(1);
    const p = (b[1] as any).c as Inline[];
    expect(p.some((x) => x.t === 'strong')).toBe(true);
    expect(p.some((x) => x.t === 'em')).toBe(true);
    expect(p.some((x) => x.t === 'br')).toBe(true);
  });

  it('fenced code with language, and an unclosed fence while streaming', () => {
    const done = parseMarkdown('```ts\nconst a = 1;\n```\nafter');
    expect(done[0]).toEqual({ t: 'code', lang: 'ts', v: 'const a = 1;', open: false });
    expect(done[1].t).toBe('p');
    const streaming = parseMarkdown('Here:\n```python\ndef f():\n    return 1');
    expect(streaming[1]).toEqual({ t: 'code', lang: 'python', v: 'def f():\n    return 1', open: true });
  });

  it('markdown inside code is not parsed', () => {
    const b = parseMarkdown('```\n**not bold** [x](https://a.b)\n```');
    expect((b[0] as any).v).toBe('**not bold** [x](https://a.b)');
  });

  it('ordered, unordered and nested lists', () => {
    const b = parseMarkdown('1. one\n2. two\n   - inner a\n   - inner b\n3. three\n\n- x\n- y');
    expect(b[0]).toMatchObject({ t: 'list', ordered: true, start: 1 });
    expect((b[0] as any).items).toHaveLength(3);
    expect((b[0] as any).items[1].some((x: Block) => x.t === 'list')).toBe(true);
    expect(b[1]).toMatchObject({ t: 'list', ordered: false });
    expect(parseMarkdown('3. a\n4. b')[0]).toMatchObject({ start: 3 });
  });

  it('tables with alignment', () => {
    const b = parseMarkdown('| Model | Credits |\n|:--|--:|\n| Qwen | 2 |\n| GLM | 1 |') as any[];
    expect(b[0].t).toBe('table');
    expect(b[0].align).toEqual(['left', 'right']);
    expect(b[0].rows).toHaveLength(2);
    expect(text(b[0].rows[1][0])).toBe('GLM');
  });

  it('inline code, strikethrough, escapes, snake_case stays plain', () => {
    const n = parseInline('use `a*b*c` and ~~old~~ \\*not em\\* my_var_name');
    expect(n.find((x) => x.t === 'code')).toEqual({ t: 'code', v: 'a*b*c' });
    expect(n.some((x) => x.t === 'del')).toBe(true);
    expect(text(n)).toContain('*not em*');
    expect(n.some((x) => x.t === 'em')).toBe(false);
  });
});

describe('markdown: as models write it (U-markdown)', () => {
  const code = (b: Block[]): string => { for (const x of b) { if (x.t === 'code') return x.v; if (x.t === 'list') for (const it of x.items) { const c = code(it); if (c) return c; } } return ''; };
  const depth = (b: Block[]): number => Math.max(0, ...b.map((x) => (x.t === 'list' ? 1 + Math.max(...x.items.map(depth)) : 0)));
  const PY = 'import os\n\n\ndef f(x):\n    if x:\n        return 1\n\treturn 2';
  it('code in a list item keeps its exact text, for every marker and indent', () => {
    for (const mark of ['- ', '* ', '1. ', '10. ']) for (const pad of [2, 3, 4, 6]) for (const gap of ['\n', '\n\n']) {
      const src = `${mark}Run:${gap}${['```python', ...PY.split('\n'), '```'].map((l) => (l ? ' '.repeat(pad) + l : l)).join('\n')}\n${mark}Next`;
      const b = parseMarkdown(src);
      expect(b, src).toHaveLength(1);
      expect((b[0] as any).items, src).toHaveLength(2);
      expect(code(b).replace(/^\s+(?=return 2)/m, '\t'), src).toBe(PY); // a tab after an odd indent may become spaces
    }
  });
  it('code in a nested item, on the marker line, with tabs, and still arriving', () => {
    expect(code(parseMarkdown('1. a\n   - b\n     ```js\n     if (x) {\n       y();\n     }\n     ```\n2. c'))).toBe('if (x) {\n  y();\n}');
    expect(code(parseMarkdown('- ```js\n  if (x)\n    y();\n  ```'))).toBe('if (x)\n  y();');
    expect(code(parseMarkdown('- a\n\t```go\n\tfunc f() {\n\t\treturn\n\t}\n\t```'))).toBe('func f() {\n\treturn\n}');
    const open = parseMarkdown('1. a\n   ```py\n   def f():\n       x\n\n') as any;
    expect(open[0].items[0][1]).toMatchObject({ t: 'code', open: true });
    expect(code(open)).toMatch(/^def f\(\):\n    x/);
    expect(code(parseMarkdown('1. a\n   ```sh\nls\n   ```\n2. b'))).toBe('ls'); // code less indented than its fence
  });
  it('lists keep their depth and go on over blank lines', () => {
    for (const s of ['- a\n  - b\n    - c\n      - d', '- a\n    - b\n        - c\n            - d', '- a\n\t- b\n\t\t- c\n\t\t\t- d', '1. a\n   - b\n     - c\n       - d']) expect(depth(parseMarkdown(s)), s).toBe(4);
    expect(parseMarkdown('1. a\n\n\n2. b\n\n   more\n\n\n3. c')).toHaveLength(1);
    expect((parseMarkdown(' 9. a\n10. b') as any)[0].items).toHaveLength(2);
    expect(parseMarkdown('- a\n\nafter').map((x) => x.t)).toEqual(['list', 'p']);
    expect(parseMarkdown('- a\n---\nb').map((x) => x.t)).toEqual(['list', 'hr', 'p']);
  });
  it('task lists', () => {
    const b = parseMarkdown('- [ ] open\n- [x] done\n- plain') as any;
    expect(b[0].tasks).toEqual([false, true, undefined]);
    expect(text(b[0].items[1][0].c)).toBe('done');
    expect((parseMarkdown('- [x](https://a.b)') as any)[0].tasks).toBeUndefined();
  });
  it('addresses with brackets, titles and <...>', () => {
    const W = 'https://en.wikipedia.org/wiki/Foo_(bar)';
    for (const s of [`[Foo](${W})`, `[Foo](${W} "t")`, `[Foo](${W} 't')`, `[Foo](<${W}>)`, `see ${W}.`, `(see ${W})`, `<${W}>`, `**Link:** ${W}`, `"${W}"`, `**${W}**`]) expect(links(parseMarkdown(s)), s).toEqual([W]);
    expect(links(parseMarkdown('见https://a.b/c。然后'))).toEqual(['https://a.b/c']);
    expect(links(parseMarkdown('<javascript:alert(1)> [x](<javascript:alert(1)>)'))).toEqual([]);
  });
  it('emphasis, line breaks, characters', () => {
    expect(parseInline('***x***')).toEqual([{ t: 'strong', c: [{ t: 'em', c: [{ t: 'text', v: 'x' }] }] }]);
    expect(parseInline('*a **b** c*')[0]).toMatchObject({ t: 'em', c: [{ v: 'a ' }, { t: 'strong' }, { v: ' c' }] });
    expect(parseInline('foo__bar__baz 2*3*4')).toEqual([{ t: 'text', v: 'foo__bar__baz 2*3*4' }]);
    expect(parseInline('a<br/>b &lt;c&gt;')).toEqual([{ t: 'text', v: 'a' }, { t: 'br' }, { t: 'text', v: 'b <c>' }]);
    expect(parseInline('`<br> &lt;`')).toEqual([{ t: 'code', v: '<br> &lt;' }]);
  });
  it('a | in code or math does not break a table row, a normal row is split at every |', () => {
    const b = parseMarkdown('| a | b |\n|---|---|\n| `x|y` | $|z|$ |\n| 1 \\| 2 | `q` |') as any;
    expect(b[0].rows.map((r: any) => r.map(text))).toEqual([['x|y', '$|z|$'], ['1 | 2', 'q']]);
  });
  it('a line under text: --- is a rule, === makes a heading', () => {
    expect(parseMarkdown('End.\n---\nNext').map((x) => x.t)).toEqual(['p', 'hr', 'p']);
    expect(parseMarkdown('Title\n=====\ntext').map((x) => x.t)).toEqual(['h', 'p']);
  });
});

describe('markdown: safety', () => {
  it('only http(s) and mailto links survive', () => {
    expect(safeHref('https://example.org/a?b=1')).toBe('https://example.org/a?b=1');
    expect(safeHref('mailto:a@b.c')).toBe('mailto:a@b.c');
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>', 'vbscript:x', '//evil.com', '/relative', 'file:///etc/passwd']) expect(safeHref(bad), bad).toBeUndefined();
    const b = parseMarkdown('[click](javascript:alert(1)) [ok](https://r0.computer)');
    expect(links(b)).toEqual(['https://r0.computer']);
  });

  it('images are never loaded: they become links (or text) instead', () => {
    const b = parseMarkdown('![tracker](https://evil.example/pixel.png?id=123)');
    expect(JSON.stringify(b)).not.toContain('"img"');
    expect(text((b[0] as any).c)).toBe('[image: tracker]');
    expect(links(b)).toEqual(['https://evil.example/pixel.png?id=123']); // visible, click-only
  });

  it('raw HTML stays text', () => {
    const b = parseMarkdown('<img src=x onerror=alert(1)><script>alert(1)</script>');
    expect(text((b[0] as any).c)).toBe('<img src=x onerror=alert(1)><script>alert(1)</script>');
  });

  it('bare URLs are linked, trailing punctuation excluded', () => {
    const n = parseInline('see https://docs.r0.computer/verify.html.');
    expect(n.find((x) => x.t === 'link')).toMatchObject({ href: 'https://docs.r0.computer/verify.html' });
  });

  it('hostile input does not blow up (no catastrophic backtracking)', () => {
    const inputs = ['*'.repeat(20000), '_'.repeat(20000), '['.repeat(20000), '**a'.repeat(7000), '`'.repeat(20000), '~~'.repeat(10000),
      '> '.repeat(5000), '- '.repeat(5000), '| '.repeat(8000) + '\n' + '|-'.repeat(8000), '1. '.repeat(5000), 'https://'.repeat(3000), '\\'.repeat(20000),
      '[a]('.repeat(5000), '[a](' + '(a)'.repeat(6000), '![a](<'.repeat(3000), '*a **b'.repeat(3000), '***a'.repeat(5000), '<br'.repeat(6000), '<sub>'.repeat(4000), '&'.repeat(20000), '<https://'.repeat(2500),
      '- a' + '\n'.repeat(20000) + 'b', '- a\n' + '  - b\n\n'.repeat(3000), '1. ```\n' + '\n'.repeat(20000),
      // U-ticks: found by a timing fuzz; the first three took from 13 seconds to minutes
      'a ' + '`'.repeat(12000) + ' b', 'Result: ' + '``'.repeat(6000) + '~~x', Array.from({ length: 200 }, (_, i) => '`'.repeat(i + 1) + 'a').join(' '),
      '**a '.repeat(10000), '__a '.repeat(10000), '~~a '.repeat(10000), 'https://a' + '!'.repeat(40000) + '@a.x', '|a|\n|-|\n' + '|`$\\|'.repeat(5000), 'https://a.b/' + '('.repeat(20000), ('- ' + ' '.repeat(3000) + 'x\n').repeat(5)];
    for (const s of inputs) {
      const t0 = performance.now();
      parseMarkdown(s);
      expect(performance.now() - t0, s.slice(0, 10)).toBeLessThan(250);
    }
  });

  it('U-ticks: a code span ends at a run of the same length; a run without one is text, and what follows is still read', () => {
    expect(parseInline('`a` ``b ` c`` ``` d ``` `e')).toEqual([{ t: 'code', v: 'a' }, { t: 'text', v: ' ' }, { t: 'code', v: 'b ` c' }, { t: 'text', v: ' ' }, { t: 'code', v: 'd' }, { t: 'text', v: ' `e' }]);
    expect(parseInline('``` **bold** `x`')).toEqual([{ t: 'text', v: '``` ' }, { t: 'strong', c: [{ t: 'text', v: 'bold' }] }, { t: 'text', v: ' ' }, { t: 'code', v: 'x' }]);
    expect(parseInline('\\`a` b`')).toEqual([{ t: 'text', v: '`a' }, { t: 'code', v: ' b' }]);
    expect(parseInline('** a **b** and __ c __d__ ~~ e ~~f~~').filter((x) => x.t !== 'text').map((x) => x.t)).toEqual(['strong', 'strong', 'del']);
  });

  it('never throws on random input', () => {
    const alphabet = '*_`~[]()!#>-|\\ \n1.ahttps:/';
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let k = 0; k < 300; k++) {
      const s = Array.from({ length: Math.floor(rnd() * 400) }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join('');
      expect(() => parseMarkdown(s)).not.toThrow();
    }
  });
});

describe('highlighter', () => {
  const kinds = (code: string, lang: string) => highlight(code, lang).filter((t) => t.k).map((t) => `${t.k}:${t.v}`);
  it('js/ts keywords, strings, numbers, comments, calls', () => {
    expect(kinds('const x = "hi" + 42; // note\nfoo(x)', 'ts')).toEqual(['kw:const', 'str:"hi"', 'num:42', 'com:// note', 'fn:foo']);
  });
  it('python: hash comments, triple-quoted strings', () => {
    expect(kinds('def f():\n    """doc"""\n    return None  # end', 'python')).toEqual(['kw:def', 'fn:f', 'str:"""doc"""', 'kw:return', 'kw:None', 'com:# end']);
  });
  it('sql is case-insensitive with -- comments', () => {
    expect(kinds('SELECT id FROM t -- x', 'sql')).toEqual(['kw:SELECT', 'kw:FROM', 'com:-- x']);
  });
  it('shell: $# is not a comment', () => {
    expect(kinds('echo $# # count', 'bash')).toEqual(['kw:echo', 'com:# count']);
  });
  it('tokens always reassemble to the exact input', () => {
    for (const [code, lang] of [['a = `x${1}` /* c */ 0x1f', 'js'], ['fn main() { let s = "a\\"b"; }', 'rust'], ['unknown "str" 12', 'brainfk'], ['"unterminated', 'js']]) {
      expect(highlight(code, lang).map((t) => t.v).join('')).toBe(code);
    }
  });
});
