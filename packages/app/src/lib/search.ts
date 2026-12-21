// Local chat search. Runs in memory on chats decrypted from the vault; no index is written to disk and nothing
// leaves the device. Case- and accent-insensitive; every word of the query must match (AND).
import { docsOf, imagesOf } from './msgDocs.ts';
import type { Chat } from './chats.ts';

export interface Hit { id: string; title: string; updatedAt: string; inTitle: boolean; snippet?: { before: string; match: string; after: string }; count: number }

/** Lowercase, strip accents. Keeps string length identical so offsets map back to the original text. */
export function fold(s: string): string {
  // U-manychats: only characters outside ASCII are looked at one by one; the rest is done by the engine at once.
  return s.replace(/[^\x00-\x7f]/gu, foldChar).replace(/[A-Z]+/g, (x) => x.toLowerCase());
}
function foldChar(ch: string): string {
  const base = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const f = (base.length === 1 ? base : ch).toLowerCase();
  return f.length === ch.length ? f : ch;
}

export function terms(q: string): string[] {
  return fold(q).split(/\s+/).map((t) => t.trim()).filter((t) => t.length > 0).slice(0, 8);
}

function snippetAt(text: string, at: number, len: number, width = 60): Hit['snippet'] {
  const start = Math.max(0, at - width);
  const end = Math.min(text.length, at + len + width);
  const clean = (s: string) => s.replace(/\s+/g, ' ');
  return { before: (start > 0 ? '…' : '') + clean(text.slice(start, at)).trimStart(), match: text.slice(at, at + len), after: clean(text.slice(at + len, end)).trimEnd() + (end < text.length ? '…' : '') };
}

export function search(query: string, chats: Chat[], limit = 50): Hit[] {
  const ts = terms(query);
  if (!ts.length) return [];
  const hits: (Hit & { score: number })[] = [];
  for (const c of chats) {
    const texts = [c.title, ...c.messages.map((m) => m.content), ...c.messages.filter((m) => m.alt).map((m) => m.alt!.content), ...c.messages.flatMap((m) => docsOf(m).map((d) => d.name)), ...c.messages.flatMap((m) => imagesOf(m).map((i) => i.name))];
    const folded = texts.map(fold);
    if (!ts.every((t) => folded.some((f) => f.includes(t)))) continue;
    const ft = fold(c.title);
    const inTitle = ts.every((t) => ft.includes(t));
    let count = 0;
    for (const f of folded) for (const t of ts) { let i = f.indexOf(t); while (i >= 0 && count < 999) { count++; i = f.indexOf(t, i + t.length); } }
    let snippet: Hit['snippet'];
    for (let k = 1; k < texts.length && !snippet; k++) { const i = folded[k].indexOf(ts[0]); if (i >= 0) snippet = snippetAt(texts[k], i, ts[0].length); }
    hits.push({ id: c.id, title: c.title, updatedAt: c.updatedAt, inTitle, snippet, count, score: (inTitle ? 1000 : 0) + Math.min(count, 50) * 10 + Date.parse(c.updatedAt) / 1e13 });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit).map(({ score, ...h }) => h);
}
