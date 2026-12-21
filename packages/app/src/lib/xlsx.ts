// U-xlsx: the cells of an Excel workbook (.xlsx, .xlsm), read in this browser: values as Excel last saved them, with
// dates and percentages as shown. Formulas are not run, macros, links, comments, charts and pictures are not read, and
// nothing is fetched. What a reader does not see in Excel (hidden sheets, rows and columns, white text, cells formatted
// to show nothing) is reported like in PDFs and Word documents (item 131).
import type { HiddenKind } from './hiddenText.ts';
import { zipEntries, part, walk, attr, unescape, notOne, EXCEL } from './ooxml.ts';

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** Text kept from one workbook; far more than a message can hold, so a huge sheet does not fill the memory. */
export const MAX_SHEET_TEXT = 400_000;
/** Text kept of what Excel does not show, counted apart: a large hidden sheet must not push out the visible ones. */
export const MAX_HIDDEN_TEXT = 100_000;
/** Unpacked sheets read from one workbook before the rest is left out (a small file can hold a lot, many times). */
const MAX_UNPACKED = 80_000_000;
/** Excel's own limits: characters in a cell, columns in a sheet. */
const MAX_CELL = 32_767, MAX_COL = 16_384;
/** Empty cells written out in a row before they are skipped (a cell far to the right must not make a huge line). */
const MAX_GAP = 30;

export interface XlsxText { visible: string; all: string; hidden: string[]; kinds: HiddenKind[]; sheets: number; /** not everything was read */ more: boolean }
/** Which values a format leaves empty or writes in white: positive numbers, negative ones, zero, text. */
type Sect = 'empty' | 'white' | undefined;
type Show = { date: 'no' | 'date' | 'time' | 'both'; percent?: { min: number; max: number }; sect?: [Sect, Sect, Sect, Sect]; white?: boolean; tiny?: boolean };

const BUILTIN: Record<number, Show['date']> = { 14: 'date', 15: 'date', 16: 'date', 17: 'date', 18: 'time', 19: 'time', 20: 'time', 21: 'time', 22: 'both', 45: 'time', 46: 'time', 47: 'time', 32: 'time', 33: 'time' };
// Chinese, Japanese and Korean Excel: dates it writes without saying what they look like.
for (const id of [27, 28, 29, 30, 31, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]) BUILTIN[id] = 'date';

/** The parts of a format, split at ";" outside quotes and escapes. */
function sections(code: string): string[] {
  const out = ['']; let q = false;
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === '"') q = !q;
    if (!q && c === '\\') { out[out.length - 1] += c + (code[++i] ?? ''); continue; }
    if (!q && c === ';') out.push(''); else out[out.length - 1] += c;
  }
  return out;
}
/** What a number format shows: a date, a time, a percentage, or the number itself; and what it leaves empty. */
export function readFormat(code: string): Show {
  const parts = sections(code.slice(0, 1000));
  const look = (s: string | undefined): Sect => s === undefined ? undefined : !s.replace(/"([^"]*)"|\\(.)|_.|\[[^\]]*\]/g, '$1$2').trim() ? 'empty' : /\[white\]/i.test(s) ? 'white' : undefined;
  let sect: Show['sect'];
  if (parts.some((s) => /\[[<>=]/.test(s))) { if (parts.every((s) => look(s) === 'empty')) sect = ['empty', 'empty', 'empty', 'empty']; } // conditions: only when nothing shows in any case
  else if (code.trim()) { const one = look(parts[0]), two = parts.length > 1; sect = [one, two ? look(parts[1]) : one, parts.length > 2 ? look(parts[2]) : one, look(parts[3])]; }
  const extra = sect?.some(Boolean) ? { sect } : {};
  const f = parts[0].replace(/"[^"]*"|\\.|_.|\*./g, '').replace(/\[(?![hms]+\])[^\]]*\]/gi, '').toLowerCase();
  if (/general/.test(f)) return { date: 'no', ...extra };
  const day = /[yd]/.test(f) || (/m/.test(f) && !/[hs]/.test(f)), time = /[hs]/.test(f);
  if (day || time) return { date: day && time ? 'both' : day ? 'date' : 'time', ...extra };
  if (f.includes('%')) { const d = /\.([0#?]+)/.exec(f)?.[1] ?? ''; return { date: 'no', percent: { min: Math.min(20, d.replace(/[^0]/g, '').length), max: Math.min(20, d.length) }, ...extra }; }
  return { date: 'no', ...extra };
}
/** 12.3400 with two to four places is 12.34. */
function places(n: number, p: { min: number; max: number }): string {
  let s = n.toFixed(p.max);
  if (p.max > p.min && s.includes('.')) { let cut = s.length; const least = s.indexOf('.') + 1 + p.min; while (cut > least && s[cut - 1] === '0') cut--; s = s.slice(0, s[cut - 1] === '.' ? cut - 1 : cut); }
  return s;
}

/** Excel's day number as an ISO date and time. Day 60 of the 1900 system never existed; days before it are one off. */
export function serialDate(n: number, show: 'date' | 'time' | 'both', d1904 = false): string | undefined {
  const s = Math.round(n * 86400);
  if (!Number.isFinite(s) || n < 0 || n > 2_958_466) return undefined;
  const days = Math.floor(s / 86400), sec = s - days * 86400;
  const time = [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60].map((x) => String(x).padStart(2, '0')).join(':');
  if (show === 'time') return days ? undefined : time; // a duration over 24 hours stays a number
  const date = new Date(d1904 ? Date.UTC(1904, 0, 1 + days) : Date.UTC(1899, 11, (days < 60 ? 31 : 30) + days)).toISOString().slice(0, 10);
  return show === 'date' && !sec ? date : `${date} ${time}`;
}

const isWhite = (rgb: string | undefined) => { const m = /^(?:[0-9a-f]{2})?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(rgb ?? ''); return !!m && m.slice(1).every((h) => parseInt(h, 16) >= 0xf8); };

export function readStyles(xml: string): Show[] {
  const fmts = new Map<number, string>(), white: boolean[] = [], tiny: boolean[] = [], filled: boolean[] = [], out: Show[] = [];
  let area = '', w = false, small = false, f = false;
  walk(xml, (t) => {
    if (/^(fonts|fills|cellXfs|cellStyleXfs|dxfs|numFmts)$/.test(t.name)) { area = t.open && !t.close ? t.name : ''; return; }
    if (t.open && t.name === 'numFmt' && area === 'numFmts') fmts.set(Number(attr(t.attrs, 'numFmtId')), attr(t.attrs, 'formatCode') ?? '');
    if (area === 'fonts') {
      if (t.name === 'font' && t.open) w = small = false;
      if (t.name === 'sz' && t.open) { const n = Number(attr(t.attrs, 'val') ?? 11); small = n < 3; } // points, as in Word documents and PDFs
      if (t.name === 'color' && t.open) w = isWhite(attr(t.attrs, 'rgb')) || attr(t.attrs, 'theme') === '0' && !attr(t.attrs, 'tint') || attr(t.attrs, 'indexed') === '9';
      if (t.name === 'font' && t.close) { white.push(w); tiny.push(small); }
    }
    if (area === 'fills') {
      if (t.name === 'fill' && t.open) f = false;
      if (t.name === 'patternFill' && t.open) f = !/^(none)?$/.test(attr(t.attrs, 'patternType') ?? '');
      if (t.name === 'gradientFill' && t.open) f = true;
      if (t.name === 'fgColor' && t.open && (isWhite(attr(t.attrs, 'rgb')) || attr(t.attrs, 'theme') === '0' && !attr(t.attrs, 'tint'))) f = false;
      if (t.name === 'fill' && t.close) filled.push(f);
    }
    if (area === 'cellXfs' && t.name === 'xf' && t.open) {
      const id = Number(attr(t.attrs, 'numFmtId') ?? 0), code = fmts.get(id);
      const show: Show = code !== undefined ? readFormat(code) : id === 9 ? { date: 'no', percent: { min: 0, max: 0 } } : id === 10 ? { date: 'no', percent: { min: 2, max: 2 } } : { date: BUILTIN[id] ?? 'no' };
      if (white[Number(attr(t.attrs, 'fontId') ?? 0)] && !filled[Number(attr(t.attrs, 'fillId') ?? 0)]) show.white = true;
      if (tiny[Number(attr(t.attrs, 'fontId') ?? 0)]) show.tiny = true;
      out.push(show);
    }
  }, () => {});
  return out;
}

/** Excel writes characters XML cannot hold as _x000D_ (and a real "_x" as _x005F_x). */
const chars = (s: string) => (s.includes('_x') ? s.replace(/_x([0-9a-f]{4})_/gi, (_, h) => { const c = parseInt(h, 16); return c < 32 && c !== 9 && c !== 10 && c !== 13 ? '' : String.fromCharCode(c); }) : s);

/** Shared or inline text: the runs joined, without the reading aids of East Asian text. */
export function readStrings(xml: string): string[] {
  const out: string[] = []; let cur = '', t = false, aid = 0;
  walk(xml, (x) => {
    if (x.name === 'si') { if (x.open) cur = ''; if (x.close) out.push(cur); }
    else if (x.name === 'rPh' && !(x.open && x.close)) aid += x.open ? 1 : -1;
    else if (x.name === 't') t = x.open && !x.close;
  }, (s) => { if (t && aid <= 0) cur += chars(unescape(s)); });
  return out;
}

const colNo = (ref: string) => { let n = 0; for (const c of /^[A-Z]{1,3}/i.exec(ref)?.[0].toUpperCase() ?? '') n = n * 26 + c.charCodeAt(0) - 64; return n; };
const truth = (v: string | undefined) => v === '1' || v === 'true';
const flat = (s: string) => { const t = s.includes('\n') || s.includes('\r') ? s.split(/\r\n|\r|\n/).map((l) => l.trim()).filter(Boolean).join(' / ') : s; return t.replace(/\t/g, ' ').trim(); };

/** Cells under a merged range: Excel shows only the first one. Rows are asked for from top to bottom. */
function merged(xml: string): (row: number, col: number) => boolean {
  const at = xml.search(/<(?:[\w.-]{1,40}:)?mergeCells[\s>]/);
  if (at < 0) return () => false;
  type M = { r1: number; c1: number; r2: number; c2: number }; const list: M[] = [];
  walk(at ? xml.slice(at) : xml, (t) => {
    if (t.name !== 'mergeCell' || !t.open) return;
    const m = /^\$?([a-z]{1,3})\$?(\d{1,7}):\$?([a-z]{1,3})\$?(\d{1,7})$/i.exec(attr(t.attrs, 'ref') ?? '');
    if (m) list.push({ c1: colNo(m[1]), r1: Number(m[2]), c2: Math.min(MAX_COL, colNo(m[3])), r2: Number(m[4]) });
    if (list.length >= 100_000) return false;
  }, () => {});
  list.sort((a, b) => a.r1 - b.r1);
  const over: (M | undefined)[] = []; let next = 0, work = 5_000_000; // ranges never overlap in a real file; a made-up one must not take minutes
  return (row, col) => {
    while (next < list.length && list[next].r1 <= row && work > 0) { const m = list[next++]; for (let c = m.c1; c <= m.c2; c++, work--) over[c] = m; }
    const m = over[col];
    return !!m && row >= m.r1 && row <= m.r2 && !(row === m.r1 && col === m.c1);
  };
}

/** One sheet: a line per row, cells joined with " | ", empty cells kept so the columns stay in place. */
export function readSheet(xml: string, strings: string[], styles: Show[], d1904: boolean, room: number, hiddenRoom: number, allHidden = false) {
  const all: string[] = [], visible: string[] = [], hidden: string[] = [], kinds = new Set<HiddenKind>();
  const steps = new Int32Array(MAX_COL + 2); let gone: Uint8Array | undefined; // hidden columns, summed up before the first row
  const covered = merged(xml);
  let rowHidden = false, rowNo = 0, row: [number, string, boolean][] = [], last = 0, size = 0, hiddenSize = 0, more = false;
  let col = 0, type = '', style: Show = { date: 'no' }, value = '', formula = '', inText = '', aid = 0;
  const line = (cells: [number, string, boolean][]) => { let at = 0, s = ''; for (const [c, t] of cells) { if (at) s += ' | '; const gap = c - at - 1; s += gap > MAX_GAP ? '… | ' : ' | '.repeat(Math.max(0, gap)); s += t; at = c; } return s; };
  const cell = () => {
    let s = value, sect: Sect = style.sect?.[3];
    if (type === 's') { if (!value.trim()) return; s = strings[Number(value)] ?? '[text missing in the file]'; }
    else if (type === 'b') s = value === '1' ? 'TRUE' : value === '0' ? 'FALSE' : value;
    else if ((type === '' || type === 'n') && value !== '') {
      const n = Number(value);
      sect = style.sect?.[n > 0 ? 0 : n < 0 ? 1 : 2];
      // A time under a date format (some built-in formats are one or the other, by language) is shown as the time.
      if (style.date !== 'no') s = serialDate(n, style.date === 'date' && n > 0 && n < 1 ? 'time' : style.date, d1904) ?? value;
      else if (style.percent && Number.isFinite(n)) s = `${places(n * 100, style.percent)}%`;
      else if (Number.isFinite(n) && value.length > 15) s = String(Number(n.toPrecision(15))); // 0.1+0.2 as Excel shows it
    } else if (type === 'str' || type === 'inlineStr') s = chars(value);
    if (value === '' && formula) s = `=${formula}`; // never calculated: say what it is instead of leaving it out
    if (s.length > MAX_CELL) { s = s.slice(0, MAX_CELL); more = true; }
    s = flat(s);
    if (!s) return;
    const off = rowHidden || !!gone![Math.min(col, MAX_COL)] || sect === 'empty' || covered(rowNo, col);
    const white = !!style.white || sect === 'white', un = allHidden || off || white || !!style.tiny;
    if (off) kinds.add('marked'); else if (white) kinds.add('white'); else if (style.tiny) kinds.add('tiny');
    // What Excel does not show has its own limit, and never ends the reading of what it does show.
    if (un) { if (hiddenSize > hiddenRoom) return; hiddenSize += s.length + 3; } else size += s.length + 3;
    row.push([col, s, un]);
  };
  const endRow = () => {
    if (!row.length) return;
    all.push(line(row));
    const seen = row.filter((c) => !c[2]), un = row.filter((c) => c[2]);
    if (seen.length) visible.push(line(seen));
    if (un.length) hidden.push(line(un).replace(/^(?:… \| | \| )+/, ''));
    row = [];
  };
  walk(xml, (t) => {
    if (t.name === 'col' && t.open && !gone) {
      if (truth(attr(t.attrs, 'hidden')) || Number(attr(t.attrs, 'width') ?? 9) < 0.2) { const a = Math.max(1, Math.trunc(Number(attr(t.attrs, 'min')))), z = Math.min(MAX_COL, Math.trunc(Number(attr(t.attrs, 'max')))); if (a <= z) { steps[a]++; steps[z + 1]--; } }
    } else if (t.name === 'row') {
      if (t.open) {
        if (!gone) { gone = new Uint8Array(MAX_COL + 1); for (let c = 1, n = 0; c <= MAX_COL; c++) { n += steps[c]; gone[c] = n > 0 ? 1 : 0; } }
        rowNo = Number(attr(t.attrs, 'r')) || rowNo + 1; rowHidden = truth(attr(t.attrs, 'hidden')) || Number(attr(t.attrs, 'ht') ?? 9) < 1; row = []; last = 0;
      }
      if (t.close) endRow();
    } else if (t.name === 'c' && gone) {
      if (t.open) { col = colNo(attr(t.attrs, 'r') ?? '') || last + 1; last = col; type = attr(t.attrs, 't') ?? ''; style = styles[Number(attr(t.attrs, 's') ?? 0)] ?? { date: 'no' }; value = ''; formula = ''; }
      if (t.close) { cell(); if (allHidden ? hiddenSize > hiddenRoom : size > room) { more = true; endRow(); return false; } }
    } else if (t.name === 'rPh' && !(t.open && t.close)) aid += t.open ? 1 : -1;
    else if (/^(v|f|t)$/.test(t.name)) inText = t.open && !t.close ? t.name : '';
  }, (s) => { if (!inText || aid > 0) return; if (inText === 'f') formula += unescape(s); else value += unescape(s); });
  return { all, visible, hidden, kinds, size, hiddenSize, more };
}

export async function readXlsx(b: Uint8Array): Promise<XlsxText> {
  if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) throw new Error('This spreadsheet is password-protected, or it is in the old .xls format. Save it as .xlsx without a password and attach it again.');
  if (b.length < 22 || b[0] !== 0x50 || b[1] !== 0x4b) throw new Error(notOne(EXCEL));
  const dir = zipEntries(b, EXCEL), get = (n: string) => part(b, dir, n, EXCEL);
  const rels = (xml: string | undefined) => { const m = new Map<string, string>(); walk(xml ?? '', (t) => { if (t.name === 'Relationship' && t.open && !/^external$/i.test(attr(t.attrs, 'TargetMode') ?? '')) m.set(attr(t.attrs, 'Id') ?? '', `${attr(t.attrs, 'Type') ?? ''}\n${attr(t.attrs, 'Target') ?? ''}`); }, () => {}); return m; };
  const target = (r: string | undefined) => r?.slice(r.indexOf('\n') + 1);
  const main = target([...rels(await get('_rels/.rels')).values()].find((r) => /\/officeDocument\n/.test(r)))?.replace(/^\//, '') ?? 'xl/workbook.xml';
  const book = await get(main);
  if (!book) throw new Error(notOne(EXCEL));
  const base = main.includes('/') ? main.slice(0, main.lastIndexOf('/') + 1) : '';
  const path = (t: string) => { const out: string[] = []; for (const x of (t.startsWith('/') ? t.slice(1) : base + t).split('/')) x === '..' ? out.pop() : x !== '.' && out.push(x); return out.join('/'); };
  const links = rels(await get(`${base}_rels/${main.slice(base.length)}.rels`));
  const byType = (k: string) => { const r = [...links.values()].find((x) => new RegExp(`/${k}\\n`).test(x)); return r ? path(target(r)!) : undefined; };
  const sheets: { name: string; id: string; hidden: boolean }[] = []; let d1904 = false;
  walk(book, (t) => {
    if (t.name === 'workbookPr' && t.open) d1904 = truth(attr(t.attrs, 'date1904'));
    if (t.name === 'sheet' && t.open) sheets.push({ name: flat(attr(t.attrs, 'name') ?? ''), id: attr(t.attrs, 'id') ?? '', hidden: /hidden/i.test(attr(t.attrs, 'state') ?? '') });
  }, () => {});
  const sp = byType('sharedStrings'), st = byType('styles');
  const strings = readStrings((sp && await get(sp)) || ''), styles = readStyles((st && await get(st)) || '');
  const all: string[] = [], visible: string[] = [], hidden: string[] = [], kinds = new Set<HiddenKind>();
  let size = 0, hiddenSize = 0, unpacked = 0, more = false, read = 0;
  const paths = new Set<string>();
  // Visible sheets first: what the user sees in Excel must not be left out because of what they do not see.
  for (const i of [...sheets.keys()].sort((a, b) => Number(sheets[a].hidden) - Number(sheets[b].hidden) || a - b)) {
    const s = sheets[i], link = links.get(s.id);
    if (!link || !/\/worksheet\n/.test(link)) continue; // chart sheets hold no cells
    const p = path(target(link)!);
    if (paths.has(p.toLowerCase())) throw new Error('This spreadsheet is damaged: it lists the same sheet twice.');
    paths.add(p.toLowerCase());
    if (s.hidden ? hiddenSize > MAX_HIDDEN_TEXT : size > MAX_SHEET_TEXT) { more ||= !s.hidden; continue; }
    if (unpacked > MAX_UNPACKED) { more = true; break; }
    const xml = await get(p);
    if (!xml) continue;
    read++; unpacked += xml.length;
    const r = readSheet(xml, strings, styles, d1904, MAX_SHEET_TEXT - size, MAX_HIDDEN_TEXT - hiddenSize, s.hidden);
    size += r.size; hiddenSize += r.hiddenSize; more ||= r.more && !s.hidden;
    if (!r.all.length) continue;
    const head = `Sheet: ${s.name}`;
    all[i] = [head, ...r.all].join('\n');
    if (s.hidden) { kinds.add('marked'); hidden.push(all[i]); continue; }
    for (const k of r.kinds) kinds.add(k);
    if (r.visible.length) visible.push([head, ...r.visible].join('\n'));
    hidden.push(...r.hidden);
  }
  if (!read) throw new Error('This spreadsheet has no sheet with cells that r0 can read.');
  return { visible: visible.join('\n\n'), all: all.filter(Boolean).join('\n\n'), hidden, kinds: [...kinds], sheets: read, more };
}
