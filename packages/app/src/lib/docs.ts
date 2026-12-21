// Private document chat: files are read in the browser; their text is sent only inside the end-to-end encrypted
// request to the attested enclave. Nothing is uploaded to r0 in readable form and nothing is stored on servers.
export const MAX_PDF_BYTES = 15_000_000;
export const MAX_TEXT_BYTES = 2_000_000;
export const MAX_FILE_BYTES = MAX_PDF_BYTES; // largest accepted file (shown in the attach tooltip)
export const MAX_TEXT_CHARS = 120_000;

import { stripInvisible, analysePage, hiddenMarkup, isMarkup, isMarkdown, type HiddenKind, type HiddenReport } from './hiddenText.ts';
import { decodeText } from './textDecode.ts';
import { readDocx, DOCX_TYPE } from './docx.ts';
import { readXlsx, XLSX_TYPE } from './xlsx.ts';

export interface ReadDoc { name: string; text: string; truncated: boolean; pages?: number; kind: 'pdf' | 'docx' | 'xlsx' | 'text'; sheets?: number;
  /** U-scanpdf: pages without any text (blank or a picture); the model gets nothing of them. */ noText?: number[];
  /** U-textenc: set when a text file was not UTF-8 */ encoding?: string;
  /** Item 131: text a reader cannot see, removed from `text`; `fullText` keeps everything for "Put back". */
  hidden?: HiddenReport; fullText?: string }

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|log|xml|html?|ya?ml|toml|ini|py|js|ts|tsx|jsx|rs|go|sol|java|c|h|cpp|sh|sql)$/i;
export function kindOf(name: string, type: string): 'pdf' | 'docx' | 'xlsx' | 'text' | undefined {
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf';
  if (type === DOCX_TYPE || /\.docx$/i.test(name)) return 'docx'; // before the text types: its type contains "xml"
  if (type === XLSX_TYPE || /\.xls[xm]$/i.test(name)) return 'xlsx';
  if (/officedocument|opendocument|ms-?(word|excel|powerpoint)/i.test(type)) return undefined; // zip or binary files, not text
  if (/^text\//.test(type) || /json|xml|csv|markdown|yaml|toml/.test(type) || TEXT_EXT.test(name)) return 'text';
  return undefined;
}

/** True if the bytes look like a PDF (the header may follow a little junk, as the spec allows). */
export function isPdf(head: Uint8Array): boolean {
  const s = new TextDecoder('latin1').decode(head.subarray(0, 1024));
  return s.includes('%PDF-');
}

/** Opens a PDF from memory: no eval, no font loading, nothing fetched for it. `close` frees the worker's copy. */
export async function openPdf(bytes: Uint8Array, more: Record<string, unknown> = {}): Promise<{ doc: any; pdfjs: any; close: () => Promise<void> }> {
  const pdfjs: any = await import('pdfjs-dist');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  try {
    const task = pdfjs.getDocument({ data: bytes, isEvalSupported: false, disableFontFace: true, disableAutoFetch: true, disableStream: true, stopAtErrors: false, ...more });
    return { doc: await task.promise, pdfjs, close: async () => { await task.destroy?.(); } };
  } catch (e: any) {
    if (e?.name === 'PasswordException') throw new Error('This PDF is password-protected. Remove the password and attach it again.');
    throw new Error('Could not read this PDF.');
  }
}

/** U-scanpdf: the PDF holds no text at all; its pages may be pictures of text. */
export class NoTextInPdf extends Error { constructor() { super('This PDF holds no text: it is probably a scan, a picture of each page. Pick a model tagged "Reads images" in the model list and attach it again; r0 then sends its pages as pictures.'); } }

export async function readDocument(f: File): Promise<ReadDoc> {
  const kind = kindOf(f.name, f.type);
  if (/\.(doc|rtf|odt|xls|xlsb|pptx?|ods|odp|pages|numbers|key)$/i.test(f.name)) throw new Error(/\.(xlsb?|ods|numbers)$/i.test(f.name) ? 'This spreadsheet format cannot be read yet. Save the file as .xlsx or CSV and attach that.' : 'This format cannot be read yet. Save the file as .docx or PDF and attach that.');
  if (!kind) throw new Error('Only PDF, Word (.docx), Excel (.xlsx) and text files are supported (for example .pdf, .docx, .xlsx, .txt, .md, .csv, .json), and images for models tagged "Reads images".');
  const max = kind === 'text' ? MAX_TEXT_BYTES : MAX_PDF_BYTES;
  if (f.size > max) throw new Error(`File too large: ${kind === 'pdf' ? 'PDFs' : kind === 'docx' ? 'Word documents' : kind === 'xlsx' ? 'spreadsheets' : 'text files'} can be up to ${max / 1_000_000} MB.`);
  let text: string;
  let full: string | undefined;
  let hiddenDoc: { kinds: HiddenKind[]; parts: string[]; chars?: number } | undefined;
  let pages: number | undefined;
  let encoding: string | undefined, sheets: number | undefined;
  const noText: number[] = []; // PDF pages that hold no text: blank, or a picture
  let unread = false; // pages not read because the text limit was reached
  if (kind === 'pdf') {
    const bytes = new Uint8Array(await f.arrayBuffer());
    if (!isPdf(bytes)) throw new Error('This is not a valid PDF file.');
    const { doc, pdfjs, close } = await openPdf(bytes);
    pages = doc.numPages;
    const out: string[] = [], all: string[] = [], hiddenParts: string[] = [];
    const kinds = new Set<HiddenKind>();
    let len = 0;
    let layers: any;
    try { layers = await doc.getOptionalContentConfig(); } catch { layers = undefined; }
    // Item 131 / review 133: what a reader sees, from the drawing operations (colour, alpha, render mode, layers,
    // squash, zero size, form nesting) and item positions. Pages that are scans with an OCR text layer keep their text.
    for (let i = 1; i <= doc.numPages && len <= MAX_TEXT_CHARS; i++) {
      const page = await doc.getPage(i);
      const r = await analysePage(page, pdfjs.OPS, layers);
      for (const k of r.kinds) kinds.add(k);
      hiddenParts.push(...r.hidden);
      all.push(r.all);
      out.push(r.visible); len += r.all.length;
      if (!r.all.trim()) noText.push(i);
      page.cleanup?.();
      if (len > MAX_TEXT_CHARS && i < doc.numPages) unread = true;
    }
    await close();
    text = out.join('\n\n');
    full = all.join('\n\n');
    hiddenDoc = { kinds: [...kinds], parts: hiddenParts };
  } else if (kind === 'docx') {
    const d = await readDocx(new Uint8Array(await f.arrayBuffer()));
    text = d.visible; full = d.all;
    hiddenDoc = { kinds: d.kinds, parts: d.hidden };
  } else if (kind === 'xlsx') {
    const d = await readXlsx(new Uint8Array(await f.arrayBuffer()));
    text = d.visible; full = d.all; unread = d.more; sheets = d.sheets;
    hiddenDoc = { kinds: d.kinds, parts: d.hidden };
  } else {
    ({ text, encoding } = decodeText(new Uint8Array(await f.arrayBuffer())));
    // Item 135: comments and hidden elements in Markdown and HTML files.
    if (isMarkup(f.name, f.type)) {
      full = text;
      const m = hiddenMarkup(text, isMarkdown(f.name, f.type));
      text = m.clean;
      hiddenDoc = { kinds: m.kinds, parts: m.removed, chars: m.chars };
    }
  }
  const tidy = (x: string) => trimLines(x.replace(/\u0000/g, '')).trim();
  full = tidy(full ?? text);
  const inv = stripInvisible(tidy(text));
  text = inv.clean;
  const kinds = new Set<HiddenKind>(hiddenDoc?.kinds ?? []);
  if (inv.count) kinds.add('unicode');
  const parts = hiddenDoc?.parts ?? [];
  const hiddenText = [parts.join(' '), inv.removed].filter(Boolean).join(' ').trim();
  // Characters (code points, whitespace not counted) left out of what the model gets.
  const hiddenChars = (hiddenDoc?.chars ?? parts.reduce((n, x) => n + [...x.replace(/\s+/g, '')].length, 0)) + inv.count;
  if (!text && !full && kind === 'pdf') throw new NoTextInPdf();
  if (!text && !full) throw new Error(kind === 'docx' ? 'No text found in this Word document.' : kind === 'xlsx' ? 'No filled cells found in this spreadsheet.' : 'This file is empty.');
  const hidden: HiddenReport | undefined = kinds.size ? { chars: hiddenChars, kinds: [...kinds], text: hiddenText.slice(0, 20_000) } : undefined;
  const cut = (x: string) => (x.length > MAX_TEXT_CHARS ? x.slice(0, MAX_TEXT_CHARS) : x);
  const truncated = text.length > MAX_TEXT_CHARS || unread;
  return { name: f.name.slice(0, 120), text: cut(text), truncated, pages, kind, ...(sheets ? { sheets } : {}), ...(noText.length ? { noText } : {}), ...(encoding ? { encoding } : {}), ...(hidden ? { hidden, fullText: cut(full) } : {}) };
}

/** Spaces and tabs before each line end removed. Line by line: a pattern for this takes minutes on a long run of spaces. */
function trimLines(x: string): string {
  return x.split('\n').map((l, i, a) => { if (i === a.length - 1) return l; let n = l.length; while (n && (l[n - 1] === ' ' || l[n - 1] === '\t')) n--; return n === l.length ? l : l.slice(0, n); }).join('\n');
}

export function docSummary(d: { pages?: number; sheets?: number; text: string; truncated?: boolean; encoding?: string; noText?: number[] }): string {
  const chars = d.text.length >= 1000 ? `${Math.round(d.text.length / 1000)}k characters` : `${d.text.length} characters`;
  return [d.pages ? `${d.pages} page${d.pages > 1 ? 's' : ''}` : '', d.sheets ? `${d.sheets} sheet${d.sheets > 1 ? 's' : ''}` : '', chars, d.truncated ? 'truncated' : '', d.noText?.length ? `no text on page${d.noText.length > 1 ? 's' : ''} ${d.noText.slice(0, 5).join(', ')}${d.noText.length > 5 ? ` and ${d.noText.length - 5} more` : ''}` : '', d.encoding ? `read as ${d.encoding}` : ''].filter(Boolean).join(' · ');
}

/** U-docturn: how a document stands in the user's own message, before the question. Not a system message: several models refuse
 *  one after the start of a chat (Qwen: "System message must be at the beginning") or skip it, and text from a file should not
 *  carry the weight of one. */
export function docMessage(name: string, text: string, truncated = false): string {
  return `The user attached a document. Answer using it when relevant.${truncated ? ' It is only the first part of a longer file; say so if the answer may depend on the rest.' : ''}\n${tagged(name, text)}`;
}
const tagged = (name: string, text: string) => `<document name="${name.replace(/"/g, "'")}">\n${text}\n</document>`;
/** U-manyfiles: all documents of one message, in the order they were attached. */
export function docsMessage(list: { name: string; text: string; truncated?: boolean }[]): string {
  if (list.length < 2) return list[0] ? docMessage(list[0].name, list[0].text, list[0].truncated) : '';
  const cut = list.filter((d) => d.truncated).map((d) => `"${d.name.replace(/"/g, "'")}"`);
  return `The user attached ${list.length} documents. Answer using them when relevant, and say which one an answer comes from.${cut.length ? ` Only the first part of ${cut.join(', ')} is here; say so if the answer may depend on the rest.` : ''}\n${list.map((d) => tagged(d.name, d.text)).join('\n\n')}`;
}
