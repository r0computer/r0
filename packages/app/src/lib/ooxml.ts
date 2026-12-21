// The common parts of Office files (.docx, .xlsx, .pptx): a zip of XML files. Reads the zip directory, inflates only the parts
// asked for with the browser's own DecompressionStream, and walks the XML as text (the page's Trusted Types policy
// allows no parser, and nothing here is ever rendered). Nothing is fetched.

/** Largest unpacked size of one part. A small file can unpack to gigabytes (a "zip bomb"): reading stops here. */
export const MAX_PART = 40_000_000;
/** What the file is called in messages. */
export interface What { a: string; name: string; ext: string; app: string }
export const WORD: What = { a: 'a Word document', name: 'Word document', ext: '.docx', app: 'Word' };
export const EXCEL: What = { a: 'an Excel spreadsheet', name: 'spreadsheet', ext: '.xlsx', app: 'Excel' };
export const SLIDES: What = { a: 'a PowerPoint presentation', name: 'presentation', ext: '.pptx', app: 'PowerPoint' };
export const notOne = (w: What) => `This is not ${w.a} (${w.ext}).`;

export interface Entry { method: number; size: number; at: number; flags: number }

/** The zip's directory: file name -> where its data is. */
export function zipEntries(b: Uint8Array, w: What = WORD): Map<string, Entry> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let end = -1;
  for (let i = b.length - 22; i >= 0 && i >= b.length - 22 - 65535; i--) if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
  // A zip's directory is at its end, so a file that was cut off has none.
  if (end < 0) throw new Error(v.byteLength > 4 && v.getUint32(0, true) === 0x04034b50 ? `This ${w.name} is incomplete: the end of the file is missing. Download or copy it again.` : notOne(w));
  const count = v.getUint16(end + 10, true);
  let p = v.getUint32(end + 16, true);
  const out = new Map<string, Entry>();
  for (let i = 0; i < count; i++) {
    if (p + 46 > b.length || v.getUint32(p, true) !== 0x02014b50) throw new Error(`This ${w.name} is damaged.`);
    const nameLen = v.getUint16(p + 28, true);
    const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nameLen)).replace(/\\/g, '/').replace(/^\//, '');
    // Two entries with one name: Word could show the text of one and the model get the other. Names in these files
    // differ in more than upper and lower case, and links to them may be spelled either way.
    if (out.has(name.toLowerCase())) throw new Error(`This ${w.name} is damaged: it holds the same file twice.`);
    out.set(name.toLowerCase(), { flags: v.getUint16(p + 8, true), method: v.getUint16(p + 10, true), size: v.getUint32(p + 20, true), at: v.getUint32(p + 42, true) });
    p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return out;
}

async function inflate(data: Uint8Array, what: What): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new Error(`This browser is too old to read ${what.name}s. Save the file as PDF and attach that.`);
  let ds: DecompressionStream;
  try { ds = new DecompressionStream('deflate-raw' as CompressionFormat); } catch { throw new Error(`This browser is too old to read ${what.name}s. Save the file as PDF and attach that.`); }
  const w = ds.writable.getWriter();
  w.write(data as BufferSource).catch(() => {}); w.close().catch(() => {}); // errors show up on the reading side
  const r = ds.readable.getReader(); // no for-await: Safari has none on streams
  const parts: Uint8Array[] = []; let n = 0;
  for (;;) {
    let x: ReadableStreamReadResult<Uint8Array>;
    try { x = await r.read() as any; } catch { throw new Error(`This ${what.name} is damaged.`); }
    if (x.done) break;
    n += x.value.length;
    if (n > MAX_PART) { void r.cancel().catch(() => {}); throw new Error(`This ${what.name} unpacks to more than ${MAX_PART / 1e6} MB of text, so it was not read.`); }
    parts.push(x.value);
  }
  const out = new Uint8Array(n); let o = 0;
  for (const x of parts) { out.set(x, o); o += x.length; }
  return out;
}

export async function part(b: Uint8Array, dir: Map<string, Entry>, name: string, w: What = WORD): Promise<string | undefined> {
  const e = dir.get(name.toLowerCase());
  if (!e) return undefined;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (e.flags & 1) throw new Error(`This ${w.name} is password-protected. Remove the password and attach it again.`);
  if (e.at + 30 > b.length || v.getUint32(e.at, true) !== 0x04034b50) throw new Error(`This ${w.name} is damaged.`);
  const from = e.at + 30 + v.getUint16(e.at + 26, true) + v.getUint16(e.at + 28, true);
  const raw = b.subarray(from, from + e.size);
  if (e.method !== 0 && e.method !== 8) throw new Error(`This ${w.name} uses a compression this app cannot read. Save it again in ${w.app}, or as PDF.`);
  const x = e.method === 8 ? await inflate(raw, w) : raw;
  if (x.length > MAX_PART) throw new Error(`This ${w.name} is too large to read.`);
  const enc = x[0] === 0xff && x[1] === 0xfe ? 'utf-16le' : x[0] === 0xfe && x[1] === 0xff ? 'utf-16be' : 'utf-8';
  return new TextDecoder(enc).decode(x);
}

// ---- XML as a flat list of tags and text ----
export type Tag = { name: string; attrs: string; open: boolean; close: boolean };
const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export const unescape = (s: string) => (s.includes('&') ? s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/gi, (m, h, d, n) => {
  if (n) return ENT[n.toLowerCase()];
  const cp = parseInt(h ?? d, h ? 16 : 10);
  return cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : '';
}) : s);
/** Calls back for each tag (name without its prefix) and each piece of text. Comments and instructions are skipped.
 *  Stops when the tag callback returns false. */
export function walk(xml: string, tag: (t: Tag) => void | false, text: (s: string) => void): void {
  let i = 0;
  while (i < xml.length) {
    const lt = xml.indexOf('<', i);
    if (lt < 0) break;
    if (lt > i) text(xml.slice(i, lt));
    if (xml.startsWith('<!--', lt)) { const e = xml.indexOf('-->', lt + 4); i = e < 0 ? xml.length : e + 3; continue; }
    if (xml.startsWith('<![CDATA[', lt)) { const e = xml.indexOf(']]>', lt); text(xml.slice(lt + 9, e < 0 ? xml.length : e).replace(/&/g, '&amp;')); i = e < 0 ? xml.length : e + 3; continue; }
    // the end of the tag: a ">" outside quotes
    let gt = lt + 1, q = '';
    for (; gt < xml.length; gt++) { const c = xml[gt]; if (q) { if (c === q) q = ''; } else if (c === '"' || c === "'") q = c; else if (c === '>') break; }
    const body = xml.slice(lt + 1, gt);
    i = gt + 1;
    if (body[0] === '?' || body[0] === '!') continue;
    const close = body[0] === '/', self = body.endsWith('/');
    const m = /^\/?([^\s/]+)/.exec(body);
    if (!m) continue;
    const name = m[1].slice(m[1].indexOf(':') + 1);
    if (tag(close ? { name, attrs: '', open: false, close: true } : { name, attrs: body.slice(m[0].length), open: true, close: self }) === false) return;
  }
}
const ws = (c: string) => c === ' ' || c === '\n' || c === '\t' || c === '\r';
/** An attribute by its name without the prefix. Reads the list from left to right, so text inside another attribute's
 *  value is never taken for an attribute, and the time grows only with the length. */
export function attr(attrs: string, name: string): string | undefined {
  const n = attrs.length; let i = 0;
  while (i < n) {
    while (i < n && (ws(attrs[i]) || attrs[i] === '/')) i++;
    const from = i;
    while (i < n && !ws(attrs[i]) && attrs[i] !== '=') i++;
    const to = i;
    while (i < n && ws(attrs[i])) i++;
    if (attrs[i] !== '=') continue; // a word without a value
    i++;
    while (i < n && ws(attrs[i])) i++;
    const q = attrs[i];
    if (q !== '"' && q !== "'") continue;
    const end = attrs.indexOf(q, i + 1);
    if (end < 0) return undefined;
    const key = attrs.slice(from, to);
    if (key.slice(key.lastIndexOf(':') + 1) === name) return unescape(attrs.slice(i + 1, end));
    i = end + 1;
  }
  return undefined;
}
