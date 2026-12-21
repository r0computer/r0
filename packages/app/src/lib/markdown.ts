// Markdown parser for model output. Produces a small AST; ui/md.tsx renders it as VNodes (never innerHTML).
// Safe by construction: no raw HTML, links only for http(s)/mailto, images are NOT loaded (an image URL in an answer
// would leak your IP address to that host), so they become plain links. Tolerates half-written text while streaming
// (an unclosed code fence renders as an open code block).

import { looksMath } from './math.ts';

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'code'; v: string }
  | { t: 'strong' | 'em' | 'del' | 'sub' | 'sup'; c: Inline[] }
  | { t: 'link'; href: string; c: Inline[] }
  | { t: 'math'; v: string; src: string; display: boolean }
  | { t: 'br' };

export type Block =
  | { t: 'p'; c: Inline[] }
  | { t: 'h'; level: number; c: Inline[] }
  | { t: 'code'; lang: string; v: string; open: boolean }
  | { t: 'quote'; c: Block[] }
  | { t: 'list'; ordered: boolean; start: number; items: Block[][]; /** Task lists: done or not, per item. */ tasks?: (boolean | undefined)[] }
  | { t: 'table'; head: Inline[][]; align: ('left' | 'right' | 'center' | '')[]; rows: Inline[][][] }
  | { t: 'math'; v: string; src: string }
  | { t: 'hr' };

export function safeHref(url: string): string | undefined {
  const u = url.trim();
  if (/^(https?:\/\/|mailto:)/i.test(u) && !/[\s<>"]/.test(u)) return u;
  return undefined;
}

/** U-math: a formula at the start of `rest`: \(..\), \[..\], $$..$$ or $..$. `$` counts only like in pandoc (no space just
 *  inside, no letter or digit right outside), and the content must look like a formula, so prices stay prices. */
function inlineMath(rest: string, before: string): Extract<Inline, { t: 'math' }> | undefined {
  let m: RegExpMatchArray | null;
  if ((m = rest.match(/^\\\(([\s\S]{1,4000}?)\\\)/)) && looksMath(m[1])) return { t: 'math', v: m[1], src: m[0], display: false };
  if ((m = rest.match(/^\\\[([\s\S]{1,4000}?)\\\]/)) && looksMath(m[1]) && /[\\^_=+<>]/.test(m[1])) return { t: 'math', v: m[1], src: m[0], display: true };
  if ((m = rest.match(/^\$\$((?:\\.|[^$\\]){1,4000})\$\$/)) && looksMath(m[1])) return { t: 'math', v: m[1], src: m[0], display: true };
  if (!/[\w$\\]/.test(before) && (m = rest.match(/^\$(?![\s$])((?:\\.|[^$\\`\n]){1,1000})\$(?![A-Za-z0-9$])/)) && !/\s$/.test(m[1]) && looksMath(m[1])) return { t: 'math', v: m[1], src: m[0], display: false };
  return undefined;
}

// U-markdown: an address may hold balanced brackets (Wikipedia's Foo_(bar)), a title in either kind of quotes, or <...>.
const DEST = String.raw`(?:<([^<>\s]{1,2000})>|((?:[^()\s<]|\([^()\s]*\))(?:[^()\s]|\([^()\s]*\)){0,2000}))(?:\s+(?:"[^"\n]{0,300}"|'[^'\n]{0,300}'))?\)`;
const IMAGE = new RegExp(String.raw`^!\[([^\]\n]{0,300})\]\(` + DEST);
const LINK = new RegExp(String.raw`^\[((?:[^\]\\\n]|\\.){1,500})\]\(` + DEST);
const BARE = /^https?:\/\/(?:[^\s<>()`"\u3001\u3002\uff0c\uff1b\uff1a\uff01\uff1f\uff08\uff09\u300c\u300d]|\([^\s<>()`"]*\))+/;
const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: '\u00a0' };

/** Finds the next run of exactly `len` backticks at or after `from`. Asked with rising `from` only. */
function tickRuns(s: string): (from: number, len: number) => number | undefined {
  let runs: Map<number, number[]> | undefined; // length -> places, the first one last
  return (from, len) => {
    if (!runs) {
      runs = new Map();
      for (const m of [...s.matchAll(/`+/g)].reverse()) { const a = runs.get(m[0].length); if (a) a.push(m.index); else runs.set(m[0].length, [m.index]); }
    }
    const a = runs.get(len);
    while (a?.length && a[a.length - 1] < from) a.pop();
    return a?.[a.length - 1];
  };
}

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  let text = '';
  const flush = () => { if (text) { out.push({ t: 'text', v: text }); text = ''; } };
  // U-ticks: every search for an end runs once, so a long run of ` or * (a model that repeats itself) cannot hang the page.
  const closers = tickRuns(s);
  const dead = new Set<string>(); // markers that nothing closes from here on
  const paired = (mark: string, rest: string, re: RegExp) => {
    if (dead.has(mark) || !/^\S/.test(rest.slice(mark.length, mark.length + 1))) return null;
    const m = rest.match(re);
    if (!m) dead.add(mark);
    return m;
  };
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    const rest = s.slice(i);
    let m: RegExpMatchArray | null;
    if (ch === '$' || ch === '\\') { const f = inlineMath(rest, s[i - 1] ?? ''); if (f) { flush(); out.push(f); i += f.src.length; continue; } }
    if (ch === '\\' && i + 1 < s.length && /[\\`*_~[\]()#>!|$-]/.test(s[i + 1])) { text += s[i + 1]; i += 2; continue; }
    if (ch === '`') { // ends at the next run of the same length (CommonMark); without one the whole run is text
      let n = 1;
      while (s[i + n] === '`') n++;
      const end = closers(i + n, n);
      if (end === undefined) text += s.slice(i, i + n);
      else { flush(); out.push({ t: 'code', v: s.slice(i + n, end).replace(/^ (.*) $/, '$1') }); }
      i = end === undefined ? i + n : end + n; continue;
    }
    if (ch === '!' && (m = rest.match(IMAGE))) {
      flush();
      const href = safeHref(m[2] ?? m[3]);
      const label = `[image${m[1] ? ': ' + m[1] : ''}]`;
      out.push(href ? { t: 'link', href, c: [{ t: 'text', v: label }] } : { t: 'text', v: label });
      i += m[0].length; continue;
    }
    if (ch === '[' && (m = rest.match(LINK))) {
      flush();
      const href = safeHref(m[2] ?? m[3]);
      out.push(href ? { t: 'link', href, c: parseInline(m[1]) } : { t: 'text', v: m[0] });
      i += m[0].length; continue;
    }
    if (ch === '<') { // the few tags models use for layout; every other tag stays text
      if ((m = rest.match(/^<br\s{0,3}\/?>/i))) { flush(); out.push({ t: 'br' }); i += m[0].length; continue; }
      if ((m = rest.match(/^<(sub|sup)>([^<>\n]{1,200})<\/\1>/))) { flush(); out.push({ t: m[1] as 'sub' | 'sup', c: parseInline(m[2]) }); i += m[0].length; continue; }
      if ((m = rest.match(/^<((?:https?:\/\/|mailto:)[^\s<>]{1,2000})>/i))) { const href = safeHref(m[1]); if (href) { flush(); out.push({ t: 'link', href, c: [{ t: 'text', v: m[1] }] }); i += m[0].length; continue; } }
    }
    if (ch === '&' && (m = rest.match(/^&(amp|lt|gt|quot|apos|#39|nbsp);/))) { text += ENTITY[m[1]]; i += m[0].length; continue; }
    const word = i > 0 && /\w/.test(s[i - 1]);
    if ((ch === '*' || (ch === '_' && !word)) && (m = rest.match(ch === '*' ? /^\*{3}([^*\n]+)\*{3}(?!\*)/ : /^_{3}([^_\n]+)_{3}(?!\w)/)) && m[1].trim() === m[1]) { flush(); out.push({ t: 'strong', c: [{ t: 'em', c: parseInline(m[1]) }] }); i += m[0].length; continue; }
    if ((ch === '*' || (ch === '_' && !word)) && s[i + 1] === ch && (m = paired(ch + ch, rest, ch === '*' ? /^\*\*(?=\S)([\s\S]*?\S)\*\*/ : /^__(?=\S)([\s\S]*?\S)__/))) { flush(); out.push({ t: 'strong', c: parseInline(m[1]) }); i += m[0].length; continue; }
    if (ch === '~' && s[i + 1] === '~' && (m = paired('~~', rest, /^~~(?=\S)([\s\S]*?\S)~~/))) { flush(); out.push({ t: 'del', c: parseInline(m[1]) }); i += m[0].length; continue; }
    if ((ch === '*' || ch === '_') && !word && (m = rest.match(ch === '*' ? /^\*(?=[^\s*])((?:[^*]|\*\*[^*]+\*\*){1,2000})\*(?!\*)/ : /^_(?=[^\s_])([^_]+)_(?!\w)/)) && !/\s$/.test(m[1])) { flush(); out.push({ t: 'em', c: parseInline(m[1]) }); i += m[0].length; continue; }
    if (ch === 'h' && (i === 0 || !/[\w/@.=-]/.test(s[i - 1])) && (m = rest.match(BARE))) {
      let end = m[0].length;
      while (".,;:!?'*~".includes(m[0][end - 1])) end--; // it starts with h, so this ends
      const href = m[0].slice(0, end);
      if (/^https?:\/\/./.test(href)) { flush(); out.push({ t: 'link', href, c: [{ t: 'text', v: href }] }); i += href.length; continue; }
    }
    text += ch; i++;
  }
  flush();
  return out;
}

const FENCE = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)(?!.*`)/;
const HR = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const HEAD = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const LIST = /^(\s*)([-*+]|(\d{1,9})[.)])(\s+)(.*)$/;

const indentOf = (l: string): number => { let n = 0; for (const c of l) { if (c === ' ') n++; else if (c === '\t') n += 4 - (n % 4); else break; } return n; };
/** Takes up to `cols` columns of leading space away. A tab that is only partly used leaves spaces, so code keeps its shape. */
function dedent(l: string, cols: number): string {
  let n = 0, k = 0;
  while (n < cols && k < l.length) { if (l[k] === ' ') n++; else if (l[k] === '\t') n += 4 - (n % 4); else break; k++; }
  return ' '.repeat(Math.max(0, n - cols)) + l.slice(k);
}
const untab = (l: string): string => (/^ *\t/.test(l) ? ' '.repeat(indentOf(l)) + l.trimStart() : l);
const closes = (l: string, fence: string): boolean => { const t = l.trim(); return t.length >= fence.length && t === fence[0].repeat(t.length); };
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

const MATH_OPEN = /^\s{0,12}(\$\$|\\\[|\\begin\{((?:equation|align|aligned|alignat|gather|gathered|multline|cases|[pbvBV]?matrix)\*?)\})/;
/** U-math: a formula that starts on line i and fills whole lines. Undefined while its end has not arrived (then the lines
 *  read as text, so an answer with a stray $$ loses nothing). */
function mathBlock(lines: string[], i: number): { v: string; src: string; next: number } | undefined {
  const m = lines[i].match(MATH_OPEN);
  if (!m) return undefined;
  const env = m[2], close = env ? `\\end{${env}}` : m[1] === '$$' ? '$$' : '\\]';
  const body: string[] = [];
  for (let k = i; k < lines.length && k < i + 100; k++) {
    const l = k === i ? lines[k].slice(m[0].length) : lines[k];
    const at = l.indexOf(close);
    if (at < 0) { body.push(l); continue; }
    if (l.slice(at + close.length).trim()) return undefined; // text after it: an inline formula
    body.push(l.slice(0, at));
    const inner = body.filter((x) => x.trim()).join('\n').trim();
    if (!looksMath(inner) || (m[1] === '\\[' && !/[\\^_=+<>]/.test(inner))) return undefined;
    return { v: env ? `${m[1]}${inner}${close}` : inner, src: lines.slice(i, k + 1).join('\n').trim(), next: k + 1 };
  }
  return undefined;
}

/** The cells of a table row. `|` ends a cell, also inside code (as on GitHub); only when that gives more cells than the
 *  table has columns, a `|` inside `code` or $math$ is taken as text. */
function cells(line: string, want = Infinity): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const split = (re: RegExp) => { const out = ['']; for (const [x] of s.matchAll(re)) { if (x === '|') out.push(''); else out[out.length - 1] += x === '\\|' ? '|' : x; } return out.map((c) => c.trim()); };
  const plain = split(/\\\||\||[^|\\]+|\\/g);
  return plain.length > want ? split(/\\\||\||`[^`]*`|\$[^$\s][^$]*\$|[^|\\`$]+|[\\`$]/g) : plain;
}

export function parseMarkdown(src: string, depth = 0): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let para: string[] = [];
  const flushPara = () => { if (para.length) { blocks.push({ t: 'p', c: joinLines(para) }); para = []; } };
  let i = 0;
  while (i < lines.length) {
    const line = untab(lines[i]);
    let m: RegExpMatchArray | null;
    if ((m = line.match(FENCE))) {
      flushPara();
      const fence = m[1], ind = indentOf(line);
      const body: string[] = [];
      i++;
      let open = true;
      while (i < lines.length) {
        if (closes(lines[i], fence)) { open = false; i++; break; }
        body.push(dedent(lines[i], ind)); i++;
      }
      blocks.push({ t: 'code', lang: m[2].toLowerCase(), v: body.join('\n'), open });
      continue;
    }
    if (!line.trim()) { flushPara(); i++; continue; }
    const f = mathBlock(lines, i);
    if (f) { flushPara(); blocks.push({ t: 'math', v: f.v, src: f.src }); i = f.next; continue; }
    if (para.length && /^ {0,3}={3,}\s*$/.test(line)) { const c = joinLines(para); para = []; blocks.push({ t: 'h', level: 1, c }); i++; continue; }
    if (HR.test(line)) { flushPara(); blocks.push({ t: 'hr' }); i++; continue; }
    if ((m = line.match(HEAD))) { flushPara(); blocks.push({ t: 'h', level: m[1].length, c: parseInline(m[2]) }); i++; continue; }
    if (/^ {0,3}>/.test(line) && depth < 4) {
      flushPara();
      const q: string[] = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) { q.push(lines[i].replace(/^ {0,3}> ?/, '')); i++; }
      blocks.push({ t: 'quote', c: parseMarkdown(q.join('\n'), depth + 1) });
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      flushPara();
      const head = cells(line);
      const align = cells(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : '')) as ('left' | 'right' | 'center' | '')[];
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) { rows.push(cells(lines[i], head.length).slice(0, head.length).map(parseInline)); i++; }
      blocks.push({ t: 'table', head: head.map(parseInline), align: align.slice(0, head.length), rows });
      continue;
    }
    if ((m = line.match(LIST)) && depth < 6) {
      flushPara();
      let base = m[1].length, inner = base; // where the marker and the text of the current item start
      const ordered = !!m[3];
      const start = ordered ? parseInt(m[3], 10) : 1;
      const items: string[][] = [];
      const tasks: (boolean | undefined)[] = [];
      let fence = '', cut = 0; // inside a code block of this item every line belongs to it, whatever its indent
      const add = (l: string, k: number) => {
        const f = l.match(FENCE);
        if (f) { fence = f[1]; cut = Math.min(k, indentOf(l)); }
        items[items.length - 1].push(dedent(l, k));
      };
      while (i < lines.length) {
        if (fence) { if (closes(lines[i], fence)) fence = ''; items[items.length - 1].push(dedent(lines[i], cut)); i++; continue; }
        const l = untab(lines[i]);
        const lm = l.match(LIST);
        if (lm && !!lm[3] === ordered && Math.abs(lm[1].length - base) <= 1 && !HR.test(l)) {
          base = lm[1].length;
          inner = base + lm[2].length + (lm[4].length > 4 ? 1 : lm[4].length);
          const task = lm[5].match(/^\[([ xX])\]\s+(?=\S)/);
          tasks.push(task ? task[1] !== ' ' : undefined);
          items.push([]);
          add(task ? lm[5].slice(task[0].length) : lm[5], 0);
          if (fence) cut = inner;
          i++; continue;
        }
        if (!l.trim()) { // blank lines: the list goes on only with an indented line or another item
          let k = i + 1;
          while (k < lines.length && !lines[k].trim()) k++;
          if (k === lines.length) break;
          const nx = untab(lines[k]), nm = nx.match(LIST);
          if (indentOf(nx) < base + 2 && !(nm && !!nm[3] === ordered && Math.abs(nm[1].length - base) <= 1)) break;
          items[items.length - 1].push(''); i = k; continue;
        }
        if (indentOf(l) >= base + 2 || (lm && lm[1].length > base)) { add(l, inner); i++; continue; }
        if (!lm && !FENCE.test(l) && !HEAD.test(l) && !HR.test(l)) { items[items.length - 1].push(l); i++; continue; } // lazy continuation
        break;
      }
      blocks.push({ t: 'list', ordered, start, items: items.map((it) => parseMarkdown(it.join('\n'), depth + 1)), ...(tasks.some((x) => x !== undefined) ? { tasks } : {}) });
      continue;
    }
    para.push(line);
    i++;
  }
  flushPara();
  return blocks;
}

function joinLines(lines: string[]): Inline[] {
  const out: Inline[] = [];
  lines.forEach((l, k) => {
    if (k) out.push({ t: 'br' });
    out.push(...parseInline(l.trim()));
  });
  return out;
}
