// Local chat search. Runs in memory on chats decrypted from the vault; no index is written to disk and nothing
// leaves the device. Looks at titles, messages, file names and the text of attached documents. Case- and accent-insensitive; every word of the query must match (AND).
import { docsOf, imagesOf } from './msgDocs.ts';
import type { Chat, Msg } from './chats.ts';

export interface Hit { id: string; title: string; updatedAt: string; inTitle: boolean; snippet?: { before: string; match: string; after: string }; /** the match is in the text of this attached document */ inDoc?: string; count: number;
  /** U-searchjump: the message to show first; none when only the title matches. */ msg?: number }

/** Lowercase, strip accents. Keeps string length identical so offsets map back to the original text. */
export function fold(s: string): string {
  // U-manychats: only characters outside ASCII are looked at one by one; the rest is done by the engine at once.
  return s.replace(/[^\x00-\x7f]/gu, foldChar).replace(/[A-Z]+/g, (x) => x.toLowerCase());
}
// SA-searchfold: letters that do not split into base + accent (Polish ł, Nordic ø, Turkish dotless ı, Croatian đ,
// Maltese ħ), Greek final sigma, and full-width forms (phone keyboards in Japanese, Chinese, Korean). One char to one
// char only, so offsets still map back; two-letter forms (ß, æ, œ, ligatures) stay as they are.
const SAME: Record<string, string> = { ł: 'l', Ł: 'l', ø: 'o', Ø: 'o', ı: 'i', đ: 'd', Đ: 'd', ħ: 'h', Ħ: 'h', ŧ: 't', Ŧ: 't', ς: 'σ' };
function foldChar(ch: string): string {
  if (SAME[ch]) return SAME[ch];
  const c = ch.charCodeAt(0);
  if (c >= 0xff01 && c <= 0xff5e) return String.fromCharCode(c - 0xfee0).toLowerCase();
  const base = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const f = (base.length === 1 ? base : ch).toLowerCase();
  return f.length === ch.length ? (SAME[f] ?? f) : ch;
}

export function terms(q: string): string[] {
  return fold(q.replace(HIDDEN, '')).split(/\s+/).map((t) => t.trim()).filter((t) => t.length > 0).slice(0, 8);
}

function snippetAt(text: string, at: number, len: number, width = 60): Hit['snippet'] {
  const start = Math.max(0, at - width);
  const end = Math.min(text.length, at + len + width);
  const clean = (s: string) => s.replace(/\s+/g, ' ');
  return { before: (start > 0 ? '…' : '') + clean(text.slice(start, at)).trimStart(), match: text.slice(at, at + len), after: clean(text.slice(at + len, end)).trimEnd() + (end < text.length ? '…' : '') };
}

/** Where the terms are in a text, as offsets into it. Text may hold accents as marks of their own ("e" + U+0301). */
export function findAll(text: string, ts: string[], max = 500): [number, number][] {
  let folded = fold(text), at: number[] | undefined;
  if (MARKS.test(text)) {
    at = []; const kept: string[] = [];
    for (let i = 0; i < text.length; i++) if (!MARKS.test(text[i])) { kept.push(folded[i]); at.push(i); }
    at.push(text.length); folded = kept.join('');
  }
  const out: [number, number][] = [];
  for (const t of ts) for (let i = folded.indexOf(t); i >= 0 && out.length < max; i = folded.indexOf(t, i + t.length)) out.push(at ? [at[i], at[i + t.length]] : [i, i + t.length]);
  return out.sort((a, b) => a[0] - b[0]);
}
// Accents written as marks of their own, and characters that do not show: soft hyphen, zero-width space/joiners, word joiner, BOM.
const MARKS = /[\u0300-\u036f\u00ad\u200b-\u200d\u2060\ufeff]/;
const HIDDEN = /[\u00ad\u200b-\u200d\u2060\ufeff]/g;

interface Part { text: string; folded: string; msg?: number; doc?: string }
// Folded once per chat object, so typing stays quick with long documents. Gone with the chats (dropSearchCache).
const partsOf = new WeakMap<Chat, Part[]>();
function parts(c: Chat): Part[] {
  let p = partsOf.get(c);
  if (!p) {
    const one = (text: string, msg?: number, doc?: string): Part => { const t = text.normalize('NFC').replace(HIDDEN, ''); return { text: t, folded: fold(t), msg, doc }; };
    const of = (m: Msg, i: number) => [one(m.content, i), ...(m.alt ? [one(m.alt.content, i)] : []), ...docsOf(m).map((d) => one(d.name, i)), ...imagesOf(m).map((x) => one(x.name, i)), ...docsOf(m).map((d) => one(d.text ?? '', i, d.name))];
    partsOf.set(c, (p = [one(c.title), ...c.messages.flatMap(of)]));
  }
  return p;
}

export function search(query: string, chats: Chat[], limit = 50): Hit[] {
  const ts = terms(query.normalize('NFC'));
  if (!ts.length) return [];
  const hits: (Hit & { score: number })[] = [];
  for (const c of chats) {
    const [title, ...rest] = parts(c);
    if (!ts.every((t) => title.folded.includes(t) || rest.some((p) => p.folded.includes(t)))) continue;
    const inTitle = ts.every((t) => title.folded.includes(t));
    let count = 0;
    for (const p of [title, ...rest]) for (const t of ts) { let i = p.folded.indexOf(t); while (i >= 0 && count < 999) { count++; i = p.folded.indexOf(t, i + t.length); } }
    // The part that holds most of the words; the first one of those, and what is on screen before the text of a document.
    let best: Part | undefined, most = 0;
    for (const p of rest) { const n = ts.filter((t) => p.folded.includes(t)).length - (p.doc ? 0.5 : 0); if (n > most) { most = n; best = p; } }
    const first = best && ts.find((t) => best!.folded.includes(t));
    const snippet = best && snippetAt(best.text, best.folded.indexOf(first!), first!.length);
    hits.push({ id: c.id, title: c.title, updatedAt: c.updatedAt, inTitle, count, ...(best ? { snippet, msg: best.msg } : {}), ...(best?.doc ? { inDoc: best.doc } : {}), score: (inTitle ? 1000 : 0) + Math.min(count, 50) * 10 + Date.parse(c.updatedAt) / 1e13 });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit).map(({ score, ...h }) => h);
}
