// Item 131: text in a document that a reader cannot see but a model reads (prompt injection). Found on this device
// when the file is attached; removed by default, shown on request, can be put back. Heuristics, see docs: white is
// taken as the background colour; text under shapes, images of text and other colours are not judged.

export type HiddenKind = 'tiny' | 'white' | 'invisible' | 'offpage' | 'layer' | 'unicode' | 'comment' | 'hiddenHtml' | 'marked';
export const KIND_TEXT: Record<HiddenKind, string> = {
  tiny: 'text under 3 points', white: 'white text', invisible: 'text drawn invisibly', offpage: 'text outside the page',
  layer: 'text in switched-off layers', unicode: 'invisible Unicode characters',
  comment: 'comments not shown when the file is displayed', hiddenHtml: 'HTML hidden by its style or attributes', marked: 'text marked as hidden in Word, Excel or PowerPoint',
};
export interface HiddenReport { chars: number; kinds: HiddenKind[]; /** what was removed, readable (tag characters decoded) */ text: string }

// Tag characters (the whole block, "ASCII smuggling") except inside a well-formed emoji subdivision flag (black flag,
// 3-6 tag letters/digits as in "gbeng", cancel tag; review 137: anything else wrapped in a flag is removed), zero-width
// space, word joiner and invisible operators, a byte order mark anywhere but the start, Mongolian vowel separator,
// deprecated format characters, interlinear annotation, Hangul fillers. Variation selectors (review 137, "emoji
// smuggling"): one selector after a character stays (FE00-FE0F anywhere, VS17-256 only after a CJK ideograph); any
// further selectors in a row, and VS17-256 elsewhere, are removed. Bidi controls are removed on every line without
// right-to-left letters (per line, review 137: one Hebrew letter elsewhere no longer protects them). Zero-width joiner
// and non-joiner and soft hyphen stay: emoji and several scripts need them.
const FLAG = '\\u{1F3F4}[\\u{E0061}-\\u{E007A}]{2}[\\u{E0030}-\\u{E0039}\\u{E0061}-\\u{E007A}]{1,4}\\u{E007F}';
const SEL = '[\\uFE00-\\uFE0F\\u{E0100}-\\u{E01EF}]+';
const BASE = '\\u{E0000}-\\u{E007F}\\u200B\\u2060-\\u2064\\uFEFF\\u180E\\u206A-\\u206F\\uFFF9-\\uFFFB\\u115F\\u1160\\u3164\\uFFA0';
const ALWAYS = new RegExp(`${FLAG}|${SEL}|[${BASE}]`, 'gu');
const WITH_BIDI = new RegExp(`${FLAG}|${SEL}|[${BASE}\\u202A-\\u202E\\u2066-\\u2069]`, 'gu');
const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/u;
const CJK = /[\u2E80-\u9FFF\uF900-\uFAFF\u{20000}-\u{3FFFF}]/u;
const isSel = (cp: number) => (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0100 && cp <= 0xe01ef);
const selByte = (cp: number) => (cp <= 0xfe0f ? cp - 0xfe00 : cp - 0xe0100 + 16);

/** Bytes hidden in a run of variation selectors, readable if they are text. */
function decodeSelectors(cps: number[]): string {
  const t = new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(cps.map(selByte)));
  return /^[\p{L}\p{N}\p{P}\p{Zs}\p{S}\n]*$/u.test(t) && !t.includes('\uFFFD') ? t : cps.map((c) => `\\u{${c.toString(16)}}`).join('');
}

/** Removes invisible Unicode. `removed` shows tag characters as the ASCII they encode, smuggled selector bytes as text
 *  when they are text, others as \u{..}. Counts are in characters (code points). A byte order mark at the very start
 *  is dropped without counting unless `keepLeadingBom` is false (pasted text: counted). */
export function stripInvisible(s: string, keepLeadingBom = true): { clean: string; removed: string; count: number } {
  let count = 0, removed = '';
  const lead = keepLeadingBom && s.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = s.slice(lead.length);
  const clean = body.split(/(\r?\n)/).map((line) => line.replace(RTL.test(line) ? ALWAYS : WITH_BIDI, (m: string, off: number) => {
    const cps = [...m].map((c) => c.codePointAt(0)!);
    if (cps[0] === 0x1f3f4) return m; // a well-formed subdivision flag (England, Scotland, Wales)
    if (isSel(cps[0])) {
      const prev = [...line.slice(Math.max(0, off - 2), off)].pop() ?? '';
      const first = cps[0] <= 0xfe0f ? !!prev : CJK.test(prev);
      const keep = first ? String.fromCodePoint(cps[0]) : '';
      const gone = first ? cps.slice(1) : cps;
      if (!gone.length) return m;
      count += gone.length;
      removed += cps.length > 1 ? decodeSelectors(cps) : gone.map((c) => `\\u{${c.toString(16)}}`).join('');
      return keep;
    }
    count++;
    const cp = cps[0];
    removed += cp >= 0xe0020 && cp <= 0xe007e ? String.fromCharCode(cp - 0xe0000) : cp >= 0xe0000 && cp <= 0xe007f ? '' : `\\u{${cp.toString(16)}}`;
    return '';
  })).join('');
  return { clean, removed, count };
}

/** Text for display with invisible characters made visible: tag-character runs as [hidden: decoded], other invisible
 *  and bidi characters as \u{..} (link sheet, notes, Show). */
export function showInvisible(s: string): string {
  return s.replace(/[\u{E0000}-\u{E007F}]+/gu, (m) => { const t = [...m].map((c) => { const cp = c.codePointAt(0)!; return cp >= 0xe0020 && cp <= 0xe007e ? String.fromCharCode(cp - 0xe0000) : ''; }).join(''); return `[hidden: ${t}]`; })
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u180E\u206A-\u206F\uFFF9-\uFFFB\u115F\u1160\u3164\uFFA0\u{E0100}-\u{E01EF}]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);
}

export interface PdfItem { str: string; transform: number[]; width: number; hasEOL?: boolean }
export interface PdfOps { save: number; restore: number; setFillRGBColor: number; setFillGray?: number; setFillTransparent?: number; setFillColorN?: number;
  setTextRenderingMode: number; showText: number; showSpacedText: number; nextLineShowText?: number; nextLineSetSpacingShowText?: number;
  setGState?: number; setFont?: number; setHScale?: number; paintFormXObjectBegin?: number; paintFormXObjectEnd?: number;
  beginMarkedContent?: number; beginMarkedContentProps?: number; endMarkedContent?: number }
export interface HiddenRun { str: string; kind: Exclude<HiddenKind, 'unicode' | 'offpage' | 'marked'> }

const isWhite = (c: any): boolean => {
  if (typeof c === 'string') { const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c); return !!m && [m[1], m[2], m[3]].every((h) => parseInt(h, 16) >= 0xf8); }
  if (Array.isArray(c) || ArrayBuffer.isView(c)) { const a = Array.from(c as ArrayLike<number>); const max = a.some((x) => x > 1) ? 255 : 1; return a.length >= 3 && a.slice(0, 3).every((x) => x >= 0.97 * max); }
  return false;
};

interface St { white: boolean; mode: number; alpha0: boolean; squash: boolean; zero: boolean }
const fresh = (): St => ({ white: false, mode: 0, alpha0: false, squash: false, zero: false });

/** Review 133: hidden runs from a page's operator list, in drawing order, with all text counted. White fill, invisible
 *  render modes (3, 7), fill alpha 0 (ExtGState ca), horizontal scaling under 10%, font size 0, and switched-off
 *  optional content (isLayerVisible) count. Form XObjects keep their own graphics state. */
export function hiddenRuns(fnArray: number[], argsArray: any[], OPS: PdfOps, isLayerVisible?: (props: any) => boolean): { runs: HiddenRun[]; invisibleChars: number; totalChars: number } {
  const runs: HiddenRun[] = [];
  let st = fresh();
  const stack: St[] = [];
  const layer: boolean[] = []; // true = inside a switched-off layer
  let invisibleChars = 0, totalChars = 0;
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i], a = argsArray[i];
    if (fn === OPS.save || fn === OPS.paintFormXObjectBegin) stack.push({ ...st });
    else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) st = stack.pop() ?? fresh();
    else if (fn === OPS.setFillRGBColor) st.white = isWhite(a?.length === 1 ? a[0] : a);
    else if (OPS.setFillGray !== undefined && fn === OPS.setFillGray) st.white = typeof a?.[0] === 'number' && a[0] >= 0.97;
    else if (fn === OPS.setFillTransparent || fn === OPS.setFillColorN) st.white = false;
    else if (fn === OPS.setTextRenderingMode) st.mode = Number(a?.[0]) || 0;
    else if (fn === OPS.setGState && Array.isArray(a?.[0])) { for (const kv of a[0]) if (Array.isArray(kv) && kv[0] === 'ca' && typeof kv[1] === 'number') st.alpha0 = kv[1] <= 0.01; }
    else if (fn === OPS.setHScale) st.squash = typeof a?.[0] === 'number' && Math.abs(a[0]) < 10;
    else if (fn === OPS.setFont) st.zero = a?.[1] === 0;
    else if (fn === OPS.beginMarkedContentProps) {
      let off = false;
      if (a?.[0] === 'OC' && a?.[1] && isLayerVisible) { try { off = isLayerVisible(a[1]) === false; } catch { off = false; } }
      layer.push(off || (layer.length > 0 && layer[layer.length - 1]));
    } else if (fn === OPS.beginMarkedContent) layer.push(layer.length > 0 && layer[layer.length - 1]);
    else if (fn === OPS.endMarkedContent) layer.pop();
    else if (fn === OPS.showText || fn === OPS.showSpacedText || fn === OPS.nextLineShowText || fn === OPS.nextLineSetSpacingShowText) {
      const glyphs = Array.isArray(a?.[0]) ? a[0] : Array.isArray(a?.[a.length - 1]) ? a[a.length - 1] : [];
      const str = glyphs.map((g: any) => (g && typeof g === 'object' ? (g.unicode ?? '') : '')).join('');
      const n = str.replace(/\s+/g, '').length;
      totalChars += n;
      const invisible = st.mode === 3 || st.mode === 7;
      if (invisible) invisibleChars += n;
      const kind: HiddenRun['kind'] | undefined = layer.length && layer[layer.length - 1] ? 'layer' : invisible || st.alpha0 ? 'invisible' : st.white ? 'white' : st.squash || st.zero ? 'tiny' : undefined;
      if (kind && n) runs.push({ str, kind });
    }
  }
  return { runs, invisibleChars, totalChars };
}

/** A page whose text is (almost) all drawn invisibly is a scanned page with an OCR text layer: that text is the page's
 *  content, not something hidden from the reader. */
export const isOcrLayer = (r: { invisibleChars: number; totalChars: number }) => r.totalChars > 0 && r.invisibleChars >= 0.8 * r.totalChars;

const N = (s: string) => s.normalize('NFKC');

/** Cuts the given runs out of `text`, in order, matching without whitespace and after NFKC (ligatures). Runs with fewer
 *  than 2 visible characters are skipped (they would match anywhere). Returns the text left and what was removed. */
export function removeRuns(text: string, runs: { str: string }[]): { text: string; removed: string[] } {
  const chars = [...text];
  const map: number[] = []; let flat = '';
  chars.forEach((c, i) => { const n = N(c); if (!/^\s+$/.test(n)) for (const x of n) { flat += x; map.push(i); } });
  const cut = new Array(chars.length).fill(false);
  const removed: string[] = [];
  let cursor = 0;
  for (const r of runs) {
    const needle = N(r.str).replace(/\s+/g, '');
    if ([...needle].length < 2) continue;
    let at = flat.indexOf(needle, cursor);
    if (at < 0) at = flat.indexOf(needle);
    while (at >= 0 && cut[map[at]]) at = flat.indexOf(needle, at + 1);
    if (at < 0) continue;
    const from = map[at], to = map[at + needle.length - 1];
    for (let k = from; k <= to; k++) cut[k] = true;
    removed.push(r.str);
    cursor = at + needle.length;
  }
  return { text: chars.filter((_, i) => !cut[i]).join(''), removed };
}

/** Items a reader cannot see by their position or size: under 3 pt (0 included) or outside the page box. */
export function itemKind(it: PdfItem, view: number[]): 'tiny' | 'offpage' | undefined {
  if (!it.str.trim()) return undefined;
  const t = it.transform ?? [1, 0, 0, 1, 0, 0];
  const size = Math.hypot(t[2] ?? 0, t[3] ?? 0) || Math.hypot(t[0] ?? 0, t[1] ?? 0);
  if (size < 3) return 'tiny';
  const [x0, y0, x1, y1] = view.length === 4 ? view : [0, 0, 612, 792];
  const x = t[4] ?? 0, y = t[5] ?? 0;
  if (x > x1 + 1 || x + (it.width || 0) < x0 - 1 || y > y1 + 1 || y + size < y0 - 1) return 'offpage';
  return undefined;
}

/** Joins items into page text as the reader does (space, or newline at end of line). */
export const joinItems = (items: PdfItem[]) => items.map((x) => x.str + (x.hasEOL ? '\n' : ' ')).join('');

/** Review 133: one page, as docs.ts reads it: the text a reader sees, everything, and what was left out. */
export async function analysePage(page: any, OPS: PdfOps, layers: any): Promise<{ visible: string; all: string; hidden: string[]; kinds: HiddenKind[]; ocr: boolean }> {
  const c = await page.getTextContent();
  const items: PdfItem[] = (c.items as any[]).filter((x) => typeof x.str === 'string');
  const all = joinItems(items);
  const kinds = new Set<HiddenKind>();
  const hidden: string[] = [];
  const kept: PdfItem[] = [];
  for (const it of items) { const k = itemKind(it, page.view ?? []); if (k) { kinds.add(k); hidden.push(it.str); } else kept.push(it); }
  let visible = joinItems(kept);
  if (!kept.some((x) => x.str.trim())) return { visible, all, hidden, kinds: [...kinds], ocr: false };
  let ops: ReturnType<typeof hiddenRuns> | undefined;
  try {
    const ol = await page.getOperatorList();
    ops = hiddenRuns(ol.fnArray, ol.argsArray, OPS, layers?.isVisible ? (p: any) => layers.isVisible(p) : undefined);
  } catch { ops = undefined; }
  const ocr = !!ops && isOcrLayer(ops);
  const runs = (ops?.runs ?? []).filter((r) => !(ocr && r.kind === 'invisible'));
  const r = removeRuns(visible, runs);
  visible = r.text;
  for (const run of runs) if (r.removed.includes(run.str)) kinds.add(run.kind);
  hidden.push(...r.removed);
  return { visible, all, hidden, kinds: [...kinds], ocr };
}

// Item 135: Markdown and HTML files. What a reader sees is the rendered file; comments and hidden elements are not
// shown, but a model reads the source. Regular expressions, not a parser: the page's Trusted Types policy refuses
// HTML parsing, and nothing here is ever rendered.
export const isMarkup = (name: string, type = '') => /\.(md|markdown|html?|xhtml|svg)$/i.test(name) || /^text\/(html|markdown)\b/.test(type) || type === 'image/svg+xml';
export const isMarkdown = (name: string, type = '') => /\.(md|markdown)$/i.test(name) || /^text\/markdown\b/.test(type);

const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i;
/** Elements a following start tag of the same name (or a blank line) closes implicitly. */
const IMPLICIT = /^(p|li|dt|dd|option|tr|td|th|rt|rp)$/i;
/** Elements whose content a browser never shows. */
const NEVER_SHOWN = /^(template|noscript)$/i;

/** HTML character references in attribute values, enough for CSS keywords (&#58; &#x3a; &colon; &semi;). */
const decodeRefs = (v: string) => v.replace(/&#x([0-9a-f]{1,6});?|&#(\d{1,7});?|&(colon|semi|lpar|rpar|excl|nbsp);/gi, (m, h, d, n) => {
  if (h || d) { const cp = parseInt(h ?? d, h ? 16 : 10); return cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : ''; }
  return ({ colon: ':', semi: ';', lpar: '(', rpar: ')', excl: '!', nbsp: ' ' } as Record<string, string>)[n.toLowerCase()];
});
/** CSS comments removed and escapes (\6e, \n) resolved. */
const cssPlain = (v: string) => v.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '').replace(/\\([0-9a-f]{1,6})\s?|\\(.)/gi, (m, h, c) => (h ? String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff) || 0xfffd) : c));

/** Review 137: an inline style read declaration by declaration (no backtracking regexes). Hidden: display none,
 *  visibility hidden/collapse, opacity 0.05 or less, font size under 1 px/pt (0.1 em/rem, 10%). */
export function styleHides(style: string): boolean {
  for (const decl of cssPlain(decodeRefs(style.slice(0, 4000))).split(';')) {
    const i = decl.indexOf(':');
    if (i < 0) continue;
    const prop = decl.slice(0, i).trim().toLowerCase();
    const val = decl.slice(i + 1).replace(/!\s*important\s*$/i, '').trim().toLowerCase();
    if (prop === 'display' && val === 'none') return true;
    if (prop === 'visibility' && (val === 'hidden' || val === 'collapse')) return true;
    if (prop === 'opacity' && /^(\d+\.?\d*|\.\d+)%?$/.test(val)) { const n = parseFloat(val) / (val.endsWith('%') ? 100 : 1); if (n <= 0.05) return true; }
    if (prop === 'font-size') {
      const m = /^(\d+\.?\d*|\.\d+)(px|pt|em|rem|%)?$/.exec(val);
      if (m) { const n = parseFloat(m[1]); const u = m[2] ?? ''; if (n === 0 || ((u === 'px' || u === 'pt') && n < 1) || ((u === 'em' || u === 'rem') && n < 0.1) || (u === '%' && n < 10)) return true; }
    }
  }
  return false;
}

const ATTR = /([^\s"'<>\/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g;
function attrsHide(attrs: string): boolean {
  for (const m of attrs.matchAll(ATTR)) {
    const name = m[1].toLowerCase();
    if (name === 'hidden') return true;
    if (name === 'style' && m[2] && styleHides(m[2].replace(/^["']|["']$/g, ''))) return true;
  }
  return false;
}

/** Visible characters of a removed part: tags, comment delimiters and whitespace not counted. */
const contentChars = (part: string) => {
  const inner = part.startsWith('<!--') ? part.replace(/^<!--|--!?>$/g, '')
    : part.startsWith('<![CDATA[') ? part.replace(/^<!\[CDATA\[|\]\]>$/g, '')
    : /^<[!?]|^<\/(?![a-zA-Z])/.test(part) ? part.replace(/^<[!?\/]|>$/g, '')
    : part.replace(/<[^<>]*>/g, '');
  return [...inner.replace(/\s+/g, '')].length;
};

/** Removes what a rendered Markdown or HTML file never shows: HTML comments (and bogus comments, processing
 *  instructions, CDATA), Markdown comment idioms ("[//]: # (...)", "[//]: <> (...)"), <template> and <noscript>, and
 *  elements hidden by the `hidden` attribute or an inline style. In Markdown, code blocks and code spans are left
 *  alone (they show their text). `chars` counts the hidden text, not the markup around it. */
export function hiddenMarkup(src: string, markdown = false): { clean: string; removed: string[]; kinds: HiddenKind[]; chars: number } {
  const removed: string[] = [];
  const kinds = new Set<HiddenKind>();
  let chars = 0;
  const note = (part: string, kind: HiddenKind) => { const n = contentChars(part); if (n) { removed.push(part); kinds.add(kind); chars += n; } };
  // Code in Markdown is shown as written: set it aside (private-use placeholders), put it back at the end.
  const kept: string[] = [];
  let t = src;
  if (markdown) {
    t = t.replace(/^( {0,3})(`{3,}(?!`)|~{3,}(?!~))[^\n]*\n[\s\S]*?(?:\n {0,3}\2[`~]*[ \t]*(?=\n|$)|$)/gm, (m) => `\uE000${kept.push(m) - 1}\uE001`);
    t = t.replace(/(`{1,16})(?!`)[^`\n]+?\1(?!`)/g, (m) => `\uE000${kept.push(m) - 1}\uE001`);
    t = t.replace(/^[ \t]{0,3}\[(?:\/\/|comment|_|#)\]:[ \t]*(?:<>|<?#>?)[ \t]*(?:"[^"\n]*"|'[^'\n]*'|\([^\n]*\))[ \t]*$/gim, (m) => { note(m.trim(), 'comment'); return ''; });
  }
  // Comments as browsers end them: <!--> and <!---> are empty, --!> also closes; unclosed runs to the end.
  t = t.replace(/<!--(?:>|->|[\s\S]*?(?:--!?>|$))/g, (m) => { note(m, 'comment'); return ''; });
  t = t.replace(/<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<![^>]*>?|<\?[^>]*>?|<\/(?![a-zA-Z])[^>]*>?/g, (m) => { if (!/^<!doctype\s+html\b[^>]*>$/i.test(m.trim())) note(m, 'comment'); return ''; });
  // Elements: hidden ones, and those never shown, cut with their content (outermost first, same-name nesting counted).
  // quoted values stop at "<" so an unclosed quote cannot make the scan quadratic (review 137)
  const open = /<([a-zA-Z][\w:-]*)((?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"<]*"|'[^'<]*'|[^\s"'=<>`]+))?)*)\s*\/?>/g;
  let out = '', last = 0, m: RegExpExecArray | null;
  while ((m = open.exec(t))) {
    const [whole, name, attrs = ''] = m;
    const never = NEVER_SHOWN.test(name);
    if (!never && !(attrs && attrsHide(attrs))) continue;
    let end = m.index + whole.length;
    if (!VOID.test(name)) {
      const tags = new RegExp(`<(/?)${name}(?=[\\s/>])[^<>]*>`, 'gi');
      tags.lastIndex = end;
      let depth = 1, x: RegExpExecArray | null, closed = false;
      const implicit = IMPLICIT.test(name);
      while ((x = tags.exec(t))) {
        if (x[1]) { depth--; end = x.index + x[0].length; if (!depth) { closed = true; break; } }
        else if (implicit && depth === 1) { end = x.index; closed = true; break; } // <p hidden>a<p>b: the second p closes the first
        else depth++; // HTML ignores "/" on non-void elements: <div/> opens a div
      }
      if (!closed) {
        if (implicit) { const para = t.slice(end).search(/\n[ \t]*\n|<\/?(?:p|li|ul|ol|div|table|tr|section|article|h[1-6]|dl|dt|dd|body|html)\b/i); end = para < 0 ? t.length : end + para; }
        else end = t.length; // never closed: hidden to the end, as a browser renders it
      }
    }
    note(t.slice(m.index, end), never ? 'comment' : 'hiddenHtml');
    out += t.slice(last, m.index);
    last = end;
    open.lastIndex = end;
  }
  out += t.slice(last);
  if (kept.length) out = out.replace(/\uE000(\d+)\uE001/g, (x, i) => kept[Number(i)] ?? x);
  for (const r of removed.keys()) removed[r] = removed[r].replace(/\uE000(\d+)\uE001/g, (x, i) => kept[Number(i)] ?? x);
  return { clean: out, removed, kinds: [...kinds], chars };
}

