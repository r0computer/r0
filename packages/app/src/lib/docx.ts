// U-docx: the text of a Word document (.docx), read in this browser. A .docx is a zip of XML files; this reads the zip
// directory, inflates only the parts it needs with the browser's own DecompressionStream, and walks the XML as text (the
// page's Trusted Types policy allows no parser, and nothing here is ever rendered). Nothing is fetched: links, embedded
// objects, macros and pictures are not followed or read.
// Text a reader does not see in Word (marked hidden, white on white, under 3 points) is reported like in PDFs (item 131).
import type { HiddenKind } from './hiddenText.ts';

export const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
import { zipEntries, part, walk, attr, unescape, notOne, WORD, type Tag } from './ooxml.ts';
export { zipEntries, MAX_PART } from './ooxml.ts';

const on = (attrs: string) => !/^(0|false|off|none)$/i.test(attr(attrs, 'val') ?? '1');
const isWhite = (hex: string | undefined) => { const m = /^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? ''); return !!m && m.slice(1).every((h) => parseInt(h, 16) >= 0xf8); };
/** A fill that makes white text readable: any colour other than none, auto or white. */
const isFill = (attrs: string) => { const f = attr(attrs, 'fill'); return (!!f && !/^auto$/i.test(f) && !isWhite(f)) || !!attr(attrs, 'themeFill') && !/^(background1|light1)$/i.test(attr(attrs, 'themeFill')!); };

/** What decides whether a run can be seen. Undefined: not set here (the style, or the default, decides). */
interface Look { hidden?: boolean; white?: boolean; tiny?: boolean; fill?: boolean }
function look(t: Tag, l: Look): void {
  if (t.name === 'vanish') l.hidden = on(t.attrs);
  else if (t.name === 'color') l.white = isWhite(attr(t.attrs, 'val'));
  else if (t.name === 'sz') { const n = Number(attr(t.attrs, 'val')); if (Number.isFinite(n)) l.tiny = n < 6; } // half points: under 3 pt
  else if (t.name === 'highlight') l.fill = !/^(none|white)$/i.test(attr(t.attrs, 'val') ?? 'none');
  else if (t.name === 'shd') l.fill = isFill(t.attrs);
}
const under = (base: Look, top: Look): Look => ({ hidden: top.hidden ?? base.hidden, white: top.white ?? base.white, tiny: top.tiny ?? base.tiny, fill: top.fill ?? base.fill });

interface Style { look: Look; basedOn?: string; level?: number; /** a table style that colours cells */ fills?: boolean; /** a list style */ list?: boolean }
/** Old formatting kept by tracked changes: never the current look. */
const CHANGE = /^(rPrChange|pPrChange|tcPrChange|tblPrChange|trPrChange|sectPrChange|tblPrExChange|numberingChange)$/;
export function readStyles(xml: string): { get: (id?: string) => Style; base: Look; /** the style of a paragraph that names none */ normal: Look } {
  const raw = new Map<string, Style>(), base: Look = {};
  let cur: Style | undefined, skip = 0, inDefault = false, normal = '';
  walk(xml, (t) => {
    if (CHANGE.test(t.name)) { if (t.open && !t.close) skip++; else if (!t.open) skip = Math.max(0, skip - 1); return; }
    if (skip) return;
    if (t.name === 'rPrDefault') inDefault = t.open && !t.close;
    if (t.name === 'style') { if (t.open) { cur = { look: {} }; const id = attr(t.attrs, 'styleId'); if (id) { raw.set(id, cur); if (attr(t.attrs, 'type') === 'paragraph' && attr(t.attrs, 'default') && !/^(0|false|off)$/i.test(attr(t.attrs, 'default')!)) normal = id; } } if (t.close) cur = undefined; return; }
    if (!t.open) return;
    if (inDefault) look(t, base);
    else if (cur) {
      if (t.name === 'basedOn') cur.basedOn = attr(t.attrs, 'val');
      else if (t.name === 'outlineLvl') { const n = Number(attr(t.attrs, 'val')); if (n >= 0 && n <= 5) cur.level = n + 1; }
      else if (t.name === 'numPr') cur.list = true;
      else { look(t, cur.look); if (t.name === 'shd' && isFill(t.attrs)) cur.fills = true; }
    }
  }, () => {});
  const done = new Map<string, Style>();
  const get = (id?: string, depth = 0): Style => {
    if (!id || depth > 20) return { look: {} };
    const have = done.get(id); if (have) return have;
    const s = raw.get(id); if (!s) return { look: {} };
    const b = get(s.basedOn, depth + 1);
    const out: Style = { look: under(b.look, s.look), level: s.level ?? b.level, fills: s.fills || b.fills, list: s.list || b.list };
    done.set(id, out);
    return out;
  };
  return { get: (id) => get(id), base, normal: get(normal).look };
}

export interface DocxText { visible: string; all: string; hidden: string[]; kinds: HiddenKind[] }
/** Parts of the document that are never its text: moved-away and older versions, and the copy for old Word versions. */
const SKIP = /^(Fallback|moveFrom|del)$/;

/** The text of one WordprocessingML part. */
export function bodyText(xml: string, styles: ReturnType<typeof readStyles>, notes?: 'footnote' | 'endnote'): DocxText {
  const kinds = new Set<HiddenKind>(), hidden: string[] = [];
  const buf = { v: '', a: '' }; // the paragraph being read
  const out = { v: [] as string[], a: [] as string[] };
  // tables: cells of a row are joined with " | "; a table inside a cell is flattened into it
  const tables: { cells: { v: string; a: string }[]; cell?: { v: string[]; a: string[] }; fills: boolean; cellFill: boolean; rowFill: boolean }[] = [];
  let skip = 0, inRun = 0, inText = 0, inPPr = 0, inRPr = 0, box = 0, tblPr = 0, pageFill = false, note = '';
  let para: { look: Look; fill: boolean; prefix: string } = { look: styles.normal, fill: !!styles.normal.fill, prefix: '' };
  // a text box sits inside a run of a paragraph: that paragraph goes on after it
  const outer: { para: typeof para; v: string; a: string; run: Look; inRun: number }[] = [];
  let run: Look = {}, runStyle: Look = {};
  let last: HiddenKind | undefined;

  const add = (s: string, isText = false) => {
    if (!s) return;
    buf.a += s;
    if (isText) {
      const l = under(styles.base, under(para.look, under(runStyle, run)));
      const tb = tables.at(-1);
      const onFill = l.fill || para.fill || pageFill || box > 0 || !!tb && (tb.fills || tb.cellFill || tb.rowFill);
      const kind: HiddenKind | undefined = l.hidden ? 'marked' : l.tiny ? 'tiny' : l.white && !onFill ? 'white' : undefined;
      if (kind && s.trim()) { kinds.add(kind); if (last === kind) hidden[hidden.length - 1] += s; else hidden.push(s); last = kind; return; }
      if (s.trim()) last = undefined;
      if (kind) return;
    }
    buf.v += s;
  };
  const put = (v: string, a: string) => {
    const cell = tables.at(-1)?.cell;
    if (cell) { if (a.trim()) { cell.v.push(v.trim()); cell.a.push(a.trim()); } } else { out.v.push(v); out.a.push(a); }
  };
  const endPara = () => {
    const pre = note + para.prefix; note = '';
    put(buf.v.trim() ? pre + buf.v : buf.v, buf.a.trim() ? pre + buf.a : buf.a);
    buf.v = buf.a = ''; para = { look: styles.normal, fill: !!styles.normal.fill, prefix: '' }; last = undefined;
  };
  walk(xml, (t) => {
    const { name, attrs } = t, start = t.open, end = t.close;
    if (SKIP.test(name) || CHANGE.test(name)) {
      // <w:del/> inside paragraph or row properties only marks them; as an element around runs it holds deleted text
      if (start && !end) skip++; else if (!start) skip = Math.max(0, skip - 1);
      return;
    }
    if (skip) return;
    switch (name) {
      case 'p': if (start && !end) { buf.v = buf.a = ''; para = { look: styles.normal, fill: !!styles.normal.fill, prefix: '' }; } else endPara(); return;
      case 'pPr': inPPr = start && !end ? 1 : 0; return;
      case 'rPr': inRPr = start && !end ? 1 : 0; return;
      case 'r': if (start && !end) { inRun++; run = {}; runStyle = {}; } else if (!start) inRun = Math.max(0, inRun - 1); return;
      case 't': inText = start && !end ? 1 : 0; return;
      case 'background': if (start) { const c = attr(attrs, 'color'); pageFill = !!c && !/^auto$/i.test(c) && !isWhite(c); } return;
      case 'txbxContent':
        if (start && !end) { box++; outer.push({ para, v: buf.v, a: buf.a, run, inRun }); buf.v = buf.a = ''; inRun = 0; }
        else if (!start && outer.length) { box--; const o = outer.pop()!; para = o.para; buf.v = o.v; buf.a = o.a; run = o.run; inRun = o.inRun; }
        return;
      case 'tbl': if (start && !end) tables.push({ cells: [], fills: false, cellFill: false, rowFill: false }); else if (!start) tables.pop(); return;
      case 'tblPr': tblPr = start && !end ? 1 : 0; return;
      case 'tr': {
        const tb = tables.at(-1); if (!tb) return;
        if (start && !end) tb.cells = [];
        else { const row = tb.cells; tb.cells = []; const v = row.map((c) => c.v).join(' | '), a = row.map((c) => c.a).join(' | '); tb.cell = undefined;
          const up = tables.at(-2)?.cell; if (up) { up.v.push(v); up.a.push(a); } else { out.v.push(v); out.a.push(a); } }
        return;
      }
      case 'tc': {
        const tb = tables.at(-1); if (!tb) return;
        if (start && !end) { tb.cell = { v: [], a: [] }; tb.cellFill = false; }
        else if (tb.cell) { tb.cells.push({ v: tb.cell.v.filter(Boolean).join(' '), a: tb.cell.a.join(' ') }); tb.cell = undefined; tb.cellFill = false; }
        return;
      }
      case 'footnote': case 'endnote':
        if (name === notes && start) { const id = attr(attrs, 'id'); note = attr(attrs, 'type') ? '' : `[${name === 'endnote' ? 'e' : ''}${id}] `; }
        return;
    }
    if (!start) return;
    if (inPPr) {
      if (name === 'pStyle') { const s = styles.get(attr(attrs, 'val')); para.look = s.look; para.fill = !!s.look.fill; if (s.level) para.prefix = '#'.repeat(s.level) + ' '; else if (s.list) para.prefix = '- '; }
      else if (name === 'numPr' && !para.prefix) para.prefix = '- ';
      else if (name === 'shd' && !inRPr) para.fill = isFill(attrs);
      return; // the paragraph mark's own run properties say nothing about its text
    }
    if (inRPr) { if (name === 'rStyle') runStyle = styles.get(attr(attrs, 'val')).look; else look(t, run); return; }
    if (tblPr) { const tb = tables.at(-1); if (tb && name === 'tblStyle') tb.fills = !!styles.get(attr(attrs, 'val')).fills; else if (tb && name === 'shd' && isFill(attrs)) tb.fills = true; return; }
    if (name === 'shd') { const tb = tables.at(-1); if (tb && tb.cell) tb.cellFill = isFill(attrs); return; }
    if (!inRun) return;
    if (name === 'tab' || name === 'ptab') add('\t');
    else if (name === 'br' || name === 'cr') add('\n');
    else if (name === 'noBreakHyphen') add('-');
    else if (name === 'footnoteReference') add(`[${attr(attrs, 'id')}]`);
    else if (name === 'endnoteReference') add(`[e${attr(attrs, 'id')}]`);
  }, (s) => { if (inText && !skip) add(unescape(s), true); });
  return { visible: out.v.join('\n'), all: out.a.join('\n'), hidden, kinds: [...kinds] };
}

const REL = /<(?:\w+:)?Relationship\b[^>]*>/g;
/** The name of the main document part, from the package's own relationship file. */
function mainPart(rels: string | undefined): string {
  for (const m of (rels ?? '').matchAll(REL)) if (/\/officeDocument$/.test(attr(m[0], 'Type') ?? '')) return (attr(m[0], 'Target') ?? '').replace(/^\//, '');
  return 'word/document.xml';
}

export async function readDocx(b: Uint8Array): Promise<DocxText> {
  // An encrypted .docx (and an old .doc) is another container format.
  if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) throw new Error('This Word document is password-protected, or it is in the old .doc format. Save it as .docx without a password and attach it again.');
  if (b.length < 22 || b[0] !== 0x50 || b[1] !== 0x4b) throw new Error(notOne(WORD));
  const dir = zipEntries(b);
  const main = mainPart(await part(b, dir, '_rels/.rels'));
  const xml = await part(b, dir, main);
  if (!xml || !/<(?:\w+:)?body[\s>]/.test(xml)) throw new Error(notOne(WORD));
  const folder = main.slice(0, main.lastIndexOf('/') + 1);
  const styles = readStyles((await part(b, dir, folder + 'styles.xml')) ?? '');
  const parts = [bodyText(xml, styles)];
  for (const n of ['footnote', 'endnote'] as const) { const x = await part(b, dir, `${folder}${n}s.xml`); if (x) parts.push(bodyText(x, styles, n)); }
  const join = (k: 'visible' | 'all') => parts.map((p) => p[k].trim()).filter(Boolean).join('\n\n').replace(/\n{4,}/g, '\n\n\n');
  return { visible: join('visible'), all: join('all'), hidden: parts.flatMap((p) => p.hidden), kinds: [...new Set(parts.flatMap((p) => p.kinds))] };
}
