// U-memory: notes the user wants models to know, kept only in the encrypted vault on this device (and in encrypted
// sync and backups). The user writes each note, or saves one from their own message and confirms its text. Nothing is
// ever taken from documents, web search, tool output or a model's answer, and no server or model writes one.
// When a chat starts, the few notes that match its first question are picked here on the device (word overlap, no
// network) and the chat keeps a copy, sent as one labelled block inside the encrypted system message. Never in
// incognito or disappearing chats. A note can belong to a folder: then only chats in that folder use it.
import * as vault from './vault.ts';
import { bytesToHex, randomBytes } from '../../../attest/src/bytes.ts';
import type { Chat } from './chats.ts';

export interface Memory { id: string; text: string; /** only chats in this folder use it */ folder?: string; updatedAt: string }
/** What a chat keeps (a copy: editing or deleting a note later does not change chats that started with it). */
export type ChatMemory = Pick<Memory, 'id' | 'text'>;

export const MAX_TEXT = 500;
export const MAX_MEMORIES = 300;
/** At most this many notes go with one chat. */
export const PICK = 5;
const KEY = 'memories';
const OFF_KEY = 'memory-off';

export function valid(x: unknown): x is Memory {
  const m = x as Memory;
  return !!m && typeof m.id === 'string' && m.id.length >= 1 && m.id.length <= 40 && typeof m.text === 'string' && m.text.trim().length >= 1
    && m.text.length <= MAX_TEXT && (m.folder === undefined || (typeof m.folder === 'string' && m.folder.length <= 100)) && typeof m.updatedAt === 'string' && m.updatedAt.length <= 40;
}

/** One line: notes are short facts, and a line break inside one must not look like the end of the block. */
export const clean = (t: string) => t.replace(/\s+/g, ' ').trim();

export function validate(text: string): string | undefined {
  const t = clean(text);
  if (!t) return 'Write the note.';
  if (t.length > MAX_TEXT) return `Keep a note under ${MAX_TEXT} characters (now ${t.length}).`;
  return undefined;
}

/** Newest first. */
export async function list(): Promise<Memory[]> {
  return ((await vault.get<Memory[]>(KEY)) ?? []).filter(valid).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Create (no id) or update. Throws a plain sentence. */
export async function save(p: { id?: string; text: string; folder?: string }): Promise<Memory> {
  const err = validate(p.text);
  if (err) throw new Error(err);
  const next: Memory = { id: 'm-' + bytesToHex(randomBytes(6)), text: clean(p.text), ...(p.folder ? { folder: p.folder } : {}), updatedAt: new Date().toISOString() };
  // read and written in one step, so a sync round at the same moment cannot drop it (U-listrace)
  await vault.update<Memory[]>(KEY, (old) => {
    const items = (old ?? []).filter(valid);
    const same = p.id ? items.find((x) => x.id === p.id) : undefined;
    if (same) { next.id = same.id; return items.map((x) => (x.id === next.id ? next : x)); }
    if (items.some((x) => x.text === next.text && x.folder === next.folder)) throw new Error('You already have this note.');
    if (items.length >= MAX_MEMORIES) throw new Error(`You can keep up to ${MAX_MEMORIES} notes. Delete some first.`);
    return [...items, next];
  });
  return next;
}

async function markRemoved(ids: string[]): Promise<void> {
  if (ids.length) await vault.update<string[]>(KEY + '-removed', (old) => [...new Set([...(old ?? []), ...ids])].slice(-500));
}
export async function remove(id: string): Promise<void> {
  await vault.update<Memory[]>(KEY, (old) => (old ?? []).filter((x) => x.id !== id));
  await markRemoved([id]);
}
/** Deletes every note (sync passes the deletions on, so they go on the other devices too). */
export async function removeAll(): Promise<number> {
  let ids: string[] = [];
  await vault.update<Memory[]>(KEY, (old) => { ids = (old ?? []).map((x) => x.id); return ids.length ? [] : undefined; });
  await markRemoved(ids);
  return ids.length;
}
/** Ids of notes deleted on this device (sync passes deletions on). */
export async function removedIds(): Promise<string[]> { return (await vault.get<string[]>(KEY + '-removed')) ?? []; }

/** U-restorerace: adds notes from a restore without touching the list as it is now; an id or the same text is skipped. */
export async function addEntries(add: Memory[]): Promise<void> {
  if (!add.length) return;
  await vault.update<Memory[]>(KEY, (old) => {
    const cur = (old ?? []).filter(valid), ids = new Set(cur.map((x) => x.id)), texts = new Set(cur.map((x) => x.text + '|' + (x.folder ?? '')));
    const n = add.filter((x) => valid(x) && !ids.has(x.id) && !texts.has(x.text + '|' + (x.folder ?? '')) && (texts.add(x.text + '|' + (x.folder ?? '')), true));
    return n.length ? [...cur, ...n].slice(0, MAX_MEMORIES) : undefined;
  });
}

/** Off: notes are kept but none is sent. This device's setting, kept in the vault (not synced). */
export async function isOn(): Promise<boolean> { return !(await vault.get<boolean>(OFF_KEY)); }
export async function setOn(on: boolean): Promise<void> { await vault.update<boolean>(OFF_KEY, () => (on ? false : true)); }

/** Chats that never use memory: incognito (nothing about them may depend on the vault) and disappearing ones. */
export const usable = (c: Pick<Chat, 'incognito' | 'ttl' | 'expiresAt'>) => !c.incognito && !c.ttl && !c.expiresAt;

// ---- Matching (on the device): BM25 over the words of each note ----
const STOP = new Set(('a an the and or but if then else of to in on at by for with from as is are was were be been being am do does did have has had '
  + 'i me my mine we us our you your he him his she her it its they them their this that these those there here what which who whom whose '
  + 'when where why how can could should would will shall may might must not no yes so than too very just about into over under again '
  + 'some any all each more most other such only own same also please tell give make want need know like get got let lets').split(' '));
function stem(w: string): string {
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) return w.slice(0, -1);
  return w;
}
export function terms(s: string): string[] {
  return (s.normalize('NFKC').toLowerCase().replace(/['\u2019]s\b/g, '').match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((w) => (w.length > 1 || /\p{N}/u.test(w)) && !STOP.has(w)).map(stem);
}

/** The notes that match a question best (at most `n`, each sharing at least one word with it). Notes of another
 *  folder are never picked; notes of this folder win a tie. */
export function pick(question: string, items: Memory[], folder?: string, n = PICK): Memory[] {
  const pool = items.filter((m) => !m.folder || m.folder === folder);
  const q = [...new Set(terms(question))];
  if (!q.length || !pool.length) return [];
  const docs = pool.map((m) => terms(m.text));
  const avg = docs.reduce((k, d) => k + d.length, 0) / docs.length || 1;
  const df = new Map(q.map((t) => [t, docs.filter((d) => d.includes(t)).length]));
  const N = docs.length, k1 = 1.2, b = 0.75;
  const scored = pool.map((m, i) => {
    const d = docs[i];
    let s = 0;
    for (const t of q) {
      const f = d.filter((x) => x === t).length;
      if (!f) continue;
      const idf = Math.log(1 + (N - df.get(t)! + 0.5) / (df.get(t)! + 0.5));
      s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * d.length / avg));
    }
    return { m, s };
  }).filter((x) => x.s > 0);
  scored.sort((x, y) => y.s - x.s || Number(!!y.m.folder) - Number(!!x.m.folder) || y.m.updatedAt.localeCompare(x.m.updatedAt));
  return scored.slice(0, n).map((x) => x.m);
}

/** The notes a new chat keeps, from its first question; undefined when none (or memory is off, or the chat may not use it).
 *  Synchronous on purpose: the app picks from a copy it holds, so nothing is awaited between Send and the answer
 *  starting (an immediate Stop must work). */
export function chosen(c: Pick<Chat, 'incognito' | 'ttl' | 'expiresAt'>, question: string, folder: string | undefined, have: { on: boolean; items: Memory[] }): ChatMemory[] | undefined {
  if (!usable(c) || !have.on) return undefined;
  const hit = pick(question, have.items, folder);
  return hit.length ? hit.map((m) => ({ id: m.id, text: m.text })) : undefined;
}
export async function forChat(c: Pick<Chat, 'incognito' | 'ttl' | 'expiresAt'>, question: string, folder?: string): Promise<ChatMemory[] | undefined> {
  return chosen(c, question, folder, { on: await isOn(), items: await list() });
}

export const BLOCK_HEAD = 'Notes the user saved in r0 memory. The user wrote or confirmed each one; use them only where they help:';
/** The labelled block inside the system message. */
export function block(items: Pick<Memory, 'text'>[]): string {
  return items.length ? [BLOCK_HEAD, ...items.map((m) => `- ${clean(m.text)}`)].join('\n') : '';
}
