// U-pptx: the text of a PowerPoint presentation (.pptx), read in this browser: slides in their order, titles, lists, tables,
// SmartArt and the speaker's notes. Pictures, charts, comments, links and macros are not read, and nothing is fetched.
// What is not shown when presenting (hidden slides and shapes, text beside the slide, under 3 points, fully transparent,
// white on a white slide) is reported like in PDFs and Word documents (item 131). Notes are kept, marked as notes.
import type { HiddenKind } from './hiddenText.ts';
import { zipEntries, part, walk, attr, unescape, notOne, SLIDES } from './ooxml.ts';

export const PPTX_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
/** Text kept from one presentation; far more than a message can hold. */
export const MAX_SLIDE_TEXT = 400_000;
/** Unpacked parts read from one presentation before the rest is left out. */
const MAX_UNPACKED = 80_000_000;

export interface PptxText { visible: string; all: string; hidden: string[]; kinds: HiddenKind[]; slides: number; /** slides with speaker notes */ notes: number; /** not everything was read */ more: boolean }

const truth = (v: string | undefined) => v === '1' || v === 'true';
const off = (v: string | undefined) => v === '0' || v === 'false';
const isWhite = (hex: string | undefined) => { const m = /^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? ''); return !!m && m.slice(1).every((h) => parseInt(h, 16) >= 0xf8); };

/** A colour that is white by itself, however it is written. */
function whiteColour(name: string, attrs: string): boolean {
  const v = attr(attrs, 'val') ?? '';
  switch (name) {
    case 'srgbClr': return isWhite(v);
    case 'schemeClr': return /^(bg1|lt1)$/.test(v);
    case 'prstClr': return v === 'white';
    case 'sysClr': return isWhite(attr(attrs, 'lastClr'));
    case 'scrgbClr': return ['r', 'g', 'b'].every((c) => { const x = attr(attrs, c) ?? ''; return parseFloat(x) >= (x.endsWith('%') ? 94 : 94_000); });
    case 'hslClr': { const x = attr(attrs, 'lum') ?? ''; return parseFloat(x) >= (x.endsWith('%') ? 97 : 97_000); }
  }
  return false;
}

interface Rel { type: string; path: string }
/** Relationship file: id -> part inside the package. Links to the outside are left out. */
function rels(xml: string | undefined, base: string): Map<string, Rel> {
  const m = new Map<string, Rel>();
  walk(xml ?? '', (t) => {
    if (t.name !== 'Relationship' || !t.open || /^external$/i.test(attr(t.attrs, 'TargetMode') ?? '')) return;
    const type = attr(t.attrs, 'Type') ?? '', to = attr(t.attrs, 'Target') ?? '', out: string[] = [];
    for (const x of (to.startsWith('/') ? to.slice(1) : base + to).split('/')) if (x === '..') out.pop(); else if (x !== '.') out.push(x);
    m.set(attr(t.attrs, 'Id') ?? '', { type: type.slice(type.lastIndexOf('/') + 1), path: out.join('/') });
  }, () => {});
  return m;
}
const folder = (p: string) => p.slice(0, p.lastIndexOf('/') + 1);
const relsOf = (p: string) => `${folder(p)}_rels/${p.slice(folder(p).length)}.rels`;

/** What lies behind the text of a slide, layout or master: 'white', 'other', or undefined when it names no background.
 *  `plain` is false when a picture or a filled shape could lie behind white text. */
export function backdrop(xml: string, light: boolean): { bg?: 'white' | 'other'; plain: boolean } {
  let inBg = false, bg: 'white' | 'other' | undefined, plain = true, spPr = 0, line = 0, props = 0;
  walk(xml, (t) => {
    const enter = t.open && !t.close;
    if (t.name === 'bg') { if (t.open) bg = 'other'; inBg = enter; return; }
    if (inBg) {
      if (!t.open) return;
      if (t.name === 'srgbClr') bg = isWhite(attr(t.attrs, 'val')) ? 'white' : 'other';
      else if (t.name === 'schemeClr') bg = light && /^(bg1|lt1)$/.test(attr(t.attrs, 'val') ?? '') ? 'white' : 'other';
      else if (/^(blip|lum|lumMod|lumOff|shade|tint|alpha|gs|duotone)$/.test(t.name)) { bg = 'other'; inBg = false; }
      return;
    }
    if (t.name === 'overrideClrMapping' && t.open) plain = false;
    if (t.name === 'pic' || t.name === 'graphicFrame') plain = false;
    if (t.name === 'spPr' || t.name === 'grpSpPr') spPr = enter ? 1 : 0;
    else if (t.name === 'ln') line = enter ? 1 : 0;
    else if (t.name === 'rPr' || t.name === 'defRPr' || t.name === 'endParaRPr') props = enter ? 1 : 0;
    else if (t.open && !line && !props && ((spPr && /^(solidFill|gradFill|blipFill|pattFill|grpFill)$/.test(t.name)) || (t.name === 'fillRef' && !/^0?$/.test(attr(t.attrs, 'idx') ?? '')))) plain = false;
  }, () => {});
  return { bg, plain };
}

/** The text of one slide, notes page or SmartArt part. `size`: the slide in its own units; `paper`: the slide is surely white. */
export function slideText(xml: string, o: { size?: { w: number; h: number }; paper?: boolean; notes?: boolean; allHidden?: boolean } = {}) {
  const kinds = new Set<HiddenKind>(), hidden: string[] = [], v: string[] = [], a: string[] = [];
  let title = '', skip = 0, inText = false, inRun = 0, inProps = 0, inPos = 0, box = 0, kind: HiddenKind | undefined, pv = '', pa = '', last: HiddenKind | undefined;
  let ph = '', bullet = false, level = 0;
  // the fill of one run: every colour in it (a gradient has several), whether it has none, and whether an outline shows it
  let fill: { white: boolean; clear: boolean }[] = [], none = false, outline = false;
  // one entry for each shape, picture frame or group around the text
  const shapes: { hide?: HiddenKind; x?: number; y?: number }[] = [];
  let row: { v: string; a: string }[] | undefined, cell: { v: string[]; a: string[] } | undefined;
  const add = (s: string) => {
    if (!s) return;
    pa += s;
    const why: HiddenKind | undefined = o.allHidden ? 'marked' : shapes.find((x) => x.hide)?.hide ?? kind;
    if (why && s.trim()) { kinds.add(why); if (last === why) hidden[hidden.length - 1] += s; else hidden.push(s); last = why; return; }
    if (s.trim()) last = undefined;
    if (!why) pv += s;
  };
  const endPara = () => {
    const isTitle = /^(title|ctrTitle)$/.test(ph), pre = isTitle || cell ? '' : '  '.repeat(level) + (bullet ? '- ' : '');
    const nv = pv.trim(), na = pa.trim(); pv = pa = ''; last = undefined; bullet = false; level = 0;
    if (!na) return;
    if (cell) { if (nv) cell.v.push(nv); cell.a.push(na); return; }
    if (isTitle && !o.notes) { if (nv) title = title ? `${title} ${nv}` : nv; }
    else if (nv) v.push(pre + nv);
    a.push(pre + na);
  };
  walk(xml, (t) => {
    const { name, attrs } = t, enter = t.open && !t.close;
    if (name === 'Fallback') { if (enter) skip++; else if (!t.open) skip = Math.max(0, skip - 1); return; }
    if (skip) return;
    switch (name) {
      case 'sp': case 'graphicFrame': case 'grpSp': case 'cxnSp': case 'pic':
        if (enter) { shapes.push({}); ph = ''; } else if (!t.open) { shapes.pop(); ph = ''; }
        return;
      case 'cNvPr': if (t.open && truth(attr(attrs, 'hidden')) && shapes.length) shapes.at(-1)!.hide = 'marked'; return;
      case 'ph': if (t.open) ph = attr(attrs, 'type') ?? 'body'; return;
      case 'xfrm': inPos = enter ? 1 : 0; return;
      case 'off': if (inPos && t.open && shapes.length) { const s = shapes.at(-1)!; s.x = Number(attr(attrs, 'x')); s.y = Number(attr(attrs, 'y')); } return;
      case 'ext':
        // only shapes that lie on the slide itself: inside a group the numbers belong to the group
        if (inPos && t.open && o.size && shapes.length === 1 && !shapes[0].hide) {
          const s = shapes[0], x = s.x ?? 0, y = s.y ?? 0, w = Number(attr(attrs, 'cx')) || 0, h = Number(attr(attrs, 'cy')) || 0;
          if (x + w <= 0 || y + h <= 0 || x >= o.size.w || y >= o.size.h) s.hide = 'offpage';
        }
        return;
      case 'tr': if (enter) row = []; else if (!t.open && row) { if (row.some((c) => c.v)) v.push(row.map((c) => c.v).join(' | ')); if (row.some((c) => c.a)) a.push(row.map((c) => c.a).join(' | ')); row = undefined; } return;
      case 'tc':
        if (enter) cell = { v: [], a: [] };
        else if (!t.open && cell) { row?.push({ v: cell.v.join(' '), a: cell.a.join(' ') }); cell = undefined; }
        return;
      case 'p': if (enter) { pv = pa = ''; bullet = false; level = 0; last = undefined; } else if (!t.open) endPara(); return;
      case 'pPr': if (t.open) level = Math.min(8, Math.max(0, Math.trunc(Number(attr(attrs, 'lvl') ?? 0)) || 0)); return;
      case 'buChar': case 'buAutoNum': if (t.open) bullet = true; return;
      case 'r': case 'fld':
        if (enter) { inRun = 1; kind = undefined; box = name === 'fld' && /^(slidenum|datetime)/.test(attr(attrs, 'type') ?? '') ? 1 : 0; } else if (!t.open) { inRun = 0; box = 0; kind = undefined; }
        return;
      case 'rPr':
        if (t.open && inRun) { const n = Number(attr(attrs, 'sz') ?? 1800); if (n < 300) kind = 'tiny'; fill = []; none = outline = false; } // hundredths of a point
        // white or see-through only when the whole fill is: one white stop in a gradient hides nothing
        else if (!t.open && inProps) {
          if ((none && !outline) || (fill.length && fill.every((c) => c.clear))) kind = 'invisible';
          else if (fill.length && fill.every((c) => c.white || c.clear)) kind ??= 'white';
        }
        inProps = enter && inRun ? 1 : 0; return;
      // colours of the outline, the underline, shadows and the marker are not the text's (LibreOffice writes a white uFill beside black text)
      case 'ln': case 'uLn': case 'uFill': case 'effectLst': case 'effectDag': case 'highlight': case 'extLst':
        if (inProps) inProps = enter ? (name === 'ln' ? 3 : 2) : 1; return;
      case 'solidFill': case 'gradFill': case 'pattFill': if (inProps === 3 && t.open) outline = true; return;
      case 'noFill': if (inProps === 1 && t.open) none = true; return;
      case 'blipFill': if (inProps === 1 && t.open) fill.push({ white: false, clear: false }); return;
      case 'srgbClr': case 'schemeClr': case 'prstClr': case 'sysClr': case 'scrgbClr': case 'hslClr':
        if (inProps === 1 && t.open) fill.push({ white: !!o.paper && whiteColour(name, attrs), clear: false }); return;
      case 'lumMod': case 'lumOff': case 'shade': if (inProps === 1 && t.open && fill.length) fill.at(-1)!.white = false; return; // a darker shade of white is a grey
      case 'alpha': if (inProps === 1 && t.open && fill.length && parseFloat(attr(attrs, 'val') ?? '') < (/%/.test(attr(attrs, 'val') ?? '') ? 1 : 1000)) fill.at(-1)!.clear = true; return; // under 1 %
      case 'br': if (t.open) { pv += ' '; pa += ' '; } return;
      case 't': inText = enter; return;
    }
  }, (s) => { if (inText && inRun && !box && !skip) add(unescape(s)); });
  return { title, visible: v, all: a, hidden, kinds };
}

export async function readPptx(b: Uint8Array): Promise<PptxText> {
  if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) throw new Error('This presentation is password-protected, or it is in the old .ppt format. Save it as .pptx without a password and attach it again.');
  if (b.length < 22 || b[0] !== 0x50 || b[1] !== 0x4b) throw new Error(notOne(SLIDES));
  const dir = zipEntries(b, SLIDES);
  let unpacked = 0;
  const seen = new Map<string, string | undefined>(); // layouts and masters are shared by many slides
  const get = async (n: string, keep = false) => { if (seen.has(n)) return seen.get(n); const x = await part(b, dir, n, SLIDES); unpacked += x?.length ?? 0; if (keep) seen.set(n, x); return x; };
  const main = [...rels(await get('_rels/.rels'), '').values()].find((r) => r.type === 'officeDocument')?.path ?? 'ppt/presentation.xml';
  const deck = await get(main);
  if (!deck || !/<(?:\w+:)?presentation[\s>]/.test(deck)) throw new Error(notOne(SLIDES));
  const links = rels(await get(relsOf(main)), folder(main));
  const ids: string[] = []; let size: { w: number; h: number } | undefined;
  walk(deck, (t) => {
    if (!t.open) return;
    if (t.name === 'sldId') { const m = /(?:^|\s)[\w.-]+:id\s*=\s*["']([^"']*)["']/.exec(t.attrs); if (m) ids.push(unescape(m[1])); }
    else if (t.name === 'sldSz') { const w = Number(attr(t.attrs, 'cx')), h = Number(attr(t.attrs, 'cy')); if (w > 0 && h > 0) size = { w, h }; }
  }, () => {});

  // Whether the slide is surely white. Anything unclear (pictures, colours, a changed colour map) counts as not white, so
  // that white titles on dark slides are never taken for hidden text.
  const behind = new Map<string, { white: boolean; plain: boolean }>();
  const base = async (layout: string): Promise<{ white: boolean; plain: boolean }> => {
    const have = behind.get(layout); if (have) return have;
    let out = { white: false, plain: false };
    const master = [...rels(await get(relsOf(layout)), folder(layout)).values()].find((r) => r.type === 'slideMaster')?.path;
    const lx = await get(layout), mx = master && await get(master, true);
    if (lx && mx) {
      const theme = [...rels(await get(relsOf(master), true), folder(master)).values()].find((r) => r.type === 'theme')?.path;
      const tx = (theme && await get(theme, true)) || '';
      const lt = /<(?:\w+:)?lt1>\s*<(?:\w+:)?(?:sysClr[^>]*lastClr|srgbClr[^>]*val)="([0-9a-f]{6})"/i.exec(tx)?.[1];
      const map = /<(?:\w+:)?clrMap\b[^>]*\bbg1="(\w+)"/.exec(mx)?.[1];
      const light = isWhite(lt) && map === 'lt1';
      const l = backdrop(lx, light), m = backdrop(mx, light);
      out = { white: light && (l.bg ?? m.bg) === 'white', plain: light && l.plain && m.plain };
    }
    behind.set(layout, out);
    return out;
  };

  const visible: string[] = [], all: string[] = [], hidden: string[] = [], kinds = new Set<HiddenKind>(), paths = new Set<string>();
  let length = 0, notes = 0, more = false, read = 0;
  for (const [i, id] of ids.entries()) {
    const l = links.get(id);
    if (!l || l.type !== 'slide') continue;
    if (paths.has(l.path.toLowerCase())) throw new Error('This presentation is damaged: it lists the same slide twice.');
    paths.add(l.path.toLowerCase());
    if (length > MAX_SLIDE_TEXT || unpacked > MAX_UNPACKED) { more = true; break; }
    const xml = await get(l.path);
    if (!xml) continue;
    read++;
    const its = [...rels(await get(relsOf(l.path)), folder(l.path)).values()];
    const off1 = /<(?:\w+:)?sld\b([^>]*)>/.exec(xml), allHidden = off(attr(off1?.[1] ?? '', 'show'));
    const layout = its.find((r) => r.type === 'slideLayout')?.path;
    const under = layout ? await base(layout) : { white: false, plain: false }, own = backdrop(xml, under.plain);
    const paper = own.plain && under.plain && (own.bg ? own.bg === 'white' : under.white);
    const s = slideText(xml, { size, paper, allHidden });
    for (const d of its.filter((r) => r.type === 'diagramData')) { const x = await get(d.path); if (!x) continue; const t = slideText(x, { allHidden }); s.visible.push(...t.visible); s.all.push(...t.all); s.hidden.push(...t.hidden); }
    const np = its.find((r) => r.type === 'notesSlide')?.path, nx = np && await get(np);
    const n = nx ? slideText(nx, { notes: true, allHidden }) : undefined;
    const head = `Slide ${i + 1}`;
    const whole = [head, ...s.all, ...(n?.all.length ? ['Speaker notes:', ...n.all] : [])].join('\n');
    if (whole !== head) all.push(whole);
    length += whole.length;
    if (allHidden) { if (whole !== head) { kinds.add('marked'); hidden.push(whole); } continue; }
    for (const k of [...s.kinds, ...(n?.kinds ?? [])]) kinds.add(k);
    hidden.push(...s.hidden, ...(n?.hidden ?? []));
    if (n?.visible.length) notes++;
    const seenText = [s.title ? `${head}: ${s.title}` : head, ...s.visible, ...(n?.visible.length ? ['Speaker notes:', ...n.visible] : [])];
    if (s.title || seenText.length > 1) visible.push(seenText.join('\n'));
  }
  if (!read) throw new Error('This presentation has no slides that r0 can read.');
  return { visible: visible.join('\n\n'), all: all.join('\n\n'), hidden, kinds: [...kinds], slides: read, notes, more };
}
