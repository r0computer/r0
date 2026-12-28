// Chat history: only in the encrypted local vault. Disappearing chats delete themselves locally.
import type { MsgDoc } from './msgDocs.ts';
import type { ImageAttachment } from './images.ts';
import * as vault from './vault.ts';
import * as tombs from './tombstones.ts';
import { forgetEvidence } from './evidence.ts';
import { forgetReplies } from './replies.ts';
import type { RelayView } from '../../../attest/src/client.ts';
import type { Receipt } from '../../../attest/src/receipt.ts';
import { bytesToHex, randomBytes } from '../../../attest/src/bytes.ts';
import { upsertIndex, cleanName, type Folder } from './organize.ts';
import type { ChatPersona, Persona } from './personas.ts';
import type { ChatMemory } from './memory.ts';

export type Ttl = '1h' | '1d' | '1w' | null;
export const TTL_MS: Record<Exclude<Ttl, null>, number> = { '1h': 3600_000, '1d': 86400_000, '1w': 7 * 86400_000 };

export interface VerifySnap {
  state: string; summary: string; measurement?: string; verifiedAt: string; provider: string;
  /** Attestation checks at send time (stored since the per-message panel; absent on older answers). */
  checks?: { id: string; status: 'pass' | 'fail' | 'warn' | 'skip'; label?: string; detail?: string }[];
  gpuCount?: number; teeType?: string;
  /** Nonce of the verification; its raw evidence may be kept in the vault (lib/evidence.ts). */
  nonce?: string;
  /** Set for providers whose bodies are sealed with EHBP (HPKE): which KEM the message was sealed with. */
  kem?: 'xwing' | 'x25519';
  /** The check could not run (offline, relay busy): nothing was found wrong, and nothing was sent. */
  unreached?: boolean;
}
export interface Msg {
  role: 'user' | 'assistant';
  content: string;
  at: string;
  doc?: MsgDoc; /** U-manyfiles: the documents after the first (lib/msgDocs.ts) */ docs?: MsgDoc[];
  /** P2: an image attached to a user message (re-encoded on this device; kept only in the encrypted vault). */
  image?: ImageAttachment; /** U-manyimages: the pictures after the first */ images?: ImageAttachment[];
  model?: string;
  verify?: VerifySnap;
  receipt?: Receipt;
  /** What the relay saw of this exchange (sizes and duration only). */
  relay?: RelayView;
  /** U-chutesorder2: every sealed piece of this (Chutes) answer carried its running count. */
  counted?: boolean;
  error?: string;
  /** The model's reasoning before its answer, as the enclave sent it (item 70). Shown collapsed, as plain text. */
  reasoning?: string;
  /** The user stopped this answer; content may be partial. */
  stopped?: boolean;
  /** The model stopped at its length limit (finish_reason "length"), so the answer ends early. */
  cut?: boolean;
  /** U-websearch: what was searched for this answer and the pages it names. No queries: the model did not search. */
  search?: import('../../../attest/src/searchEvents.ts').SearchUse;
  /** Older pictures of this chat that did not fit into the request for this answer. */
  imagesLeft?: number;
  /** Compare mode: a second model's answer to the same question, shown side by side. Never sent back to a model;
   *  follow-up questions use the main answer (the user can swap which one that is). */
  alt?: Msg;
  /** U-speed2: the model was asked for short thinking, the default for this model (Settings: Short thinking). */
  quickAuto?: boolean;
  /** U-speed2 (a question): the user asked the model to think longer for this one message. */
  longer?: boolean;
  /** This answer came from another provider because the chosen one failed before answering. */
  failover?: { from: string; fromProvider: string; reason: string };
  /** Review 97e: this answer came from a backup file or a readable export; its checks were run by the browser that
   *  made the file, not by this one (the receipt is checked again here). */
  restored?: { kind: 'backup' | 'export' | 'chatgpt' | 'claude'; at: string };
  /** Item 112: what the page watch had seen when this answer was requested (DOM changes r0 did not make). */
  page?: { changes: number; first?: string; watched: boolean };
  /** U-memory: the memory notes that went with the request for this answer (shown in its check panel). */
  memory?: string[];
  /** S1c: a Shielded model answered (a provider that reads the text; personal data was swapped on this device). */
  shielded?: boolean;
  /** PHALA-shield: the forwarder enclave's signed record of this answer, with the salt of its hashes and this device's check */
  shieldRecord?: { record: import('../../../attest/src/shieldRecord.ts').ShieldRecord; salt: string; ok: boolean; checks: import('../../../attest/src/shieldRecord.ts').RecordCheck[] };
}
export interface Chat { /** U-folderprompt: the folder a chat that has no message yet will be put in; never stored */ startIn?: { id: string; name: string }; id: string; title: string; model: string; createdAt: string; updatedAt: string; ttl: Ttl; expiresAt?: string; messages: Msg[]; /** never written to the vault */ incognito?: boolean;
  /** System prompt this chat started with (a copy, so later edits to the persona do not change it). */ persona?: ChatPersona;
  /** U-memory: notes picked for this chat from its first question (a copy); memoryOff: the user left them out here. */ memory?: ChatMemory[]; memoryOff?: boolean;
  /** Random per-chat secret sent inside sealed bodies so a provider's prompt cache is scoped to this chat only. */ cacheSecret?: string;
  /** Item 147 (review 149): independent random secret for the prompt-cache tag (never sent anywhere; only its hash, as the tag). */ saltSecret?: string;
  /** S1c: placeholder <-> value for Shielded models, and the words shown on purpose. Never sent. */ shield?: import('./shieldTurn.ts').ChatShield }
export interface ChatIndexItem { id: string; title: string; updatedAt: string; expiresAt?: string; ttl: Ttl; pinned?: boolean; folder?: string; /** last pin/folder/rename change (for sync) */ metaAt?: string }

const DEFAULT_TTL_KEY = 'r0-default-ttl';
/** Timer for new chats (this device's setting; panic wipe clears it). */
export function defaultTtl(): Ttl { try { const v = localStorage.getItem(DEFAULT_TTL_KEY); return v && v in TTL_MS ? (v as Ttl) : null; } catch { return null; } }
export function setDefaultTtl(t: Ttl): void { try { t ? localStorage.setItem(DEFAULT_TTL_KEY, t) : localStorage.removeItem(DEFAULT_TTL_KEY); } catch { /* storage blocked */ } }

export function newChat(model: string, ttl: Ttl = defaultTtl()): Chat {
  const now = new Date().toISOString();
  return { id: bytesToHex(randomBytes(8)), title: 'New chat', model, createdAt: now, updatedAt: now, ttl, messages: [], cacheSecret: bytesToHex(randomBytes(32)), saltSecret: bytesToHex(randomBytes(32)) };
}

export async function index(): Promise<ChatIndexItem[]> { return ((await vault.get<ChatIndexItem[]>('chats')) ?? []).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)); }
/** Review 97b: every write of the chat list goes through one serialized read-change-write (this tab and, with Web
 *  Locks, other tabs). Concurrent writers (a reply finishing, a sync round, the disappearing sweep) used to lose each
 *  other's changes, leaving chats outside the list: never swept, and deleted on other devices by sync. */
async function updateIndex(change: (list: ChatIndexItem[]) => ChatIndexItem[]): Promise<void> {
  await vault.update<ChatIndexItem[]>('chats', (old) => change(old ?? []), (old, next) => listLost(old ?? [], next));
}
/** SA-ttldisk: a chat left the list or one was renamed. The list then gets a new record key, so the copies the
 *  browser's database files keep (with the old title) cannot be opened any more. */
export function listLost(old: ChatIndexItem[], next: ChatIndexItem[]): boolean {
  const now = new Map(next.map((x) => [x.id, x.title]));
  return old.some((x) => now.get(x.id) !== x.title);
}
export async function load(id: string): Promise<Chat | undefined> {
  const c = await vault.get<Chat>('chat:' + id);
  // Review 149: older chats get their own random tag secret (kept from the next save on).
  return c && !c.saltSecret ? { ...c, saltSecret: bytesToHex(randomBytes(32)) } : c;
}

/** Title from the first user message; a chat that starts with a document is named after the file too. */
export function titleFor(first: Msg): string {
  const t = first.content.replace(/\s+/g, ' ').trim();
  return (first.doc ? (t ? `${first.doc.name}: ${t}` : first.doc.name) : t || 'Chat').slice(0, 60);
}

export async function save(c: Chat): Promise<void> {
  if (c.incognito) return; // incognito chats live in memory only
  c.updatedAt = new Date().toISOString();
  if (c.ttl) c.expiresAt = expiryOf(c.createdAt, c.ttl);
  else delete c.expiresAt;
  if (c.title === 'New chat') { const first = c.messages.find((m) => m.role === 'user'); if (first) c.title = titleFor(first); }
  const { startIn, ...stored } = c;
  await vault.put('chat:' + c.id, stored);
  await updateIndex((l) => {
    const first = !!startIn && !l.some((x) => x.id === c.id); // later the list knows better: the chat may have been moved
    const next = upsertIndex(l, { id: c.id, title: c.title, updatedAt: c.updatedAt, expiresAt: c.expiresAt, ttl: c.ttl });
    return first ? next.map((x) => (x.id === c.id ? { ...x, folder: startIn!.id } : x)) : next;
  });
  dropSearchCache();
}

/** U-midanswer: writes a finished answer into the stored chat. Only the messages (and the model asked) change: a title, timer or anything else
 *  set while the model was answering stays. A chat deleted meanwhile (here, in another tab or by its timer) is not
 *  written back; then this returns undefined. */
export async function saveAnswer(id: string, messages: Msg[], model: string, saltSecret?: string, shield?: Chat['shield']): Promise<Chat | undefined> {
  let out: Chat | undefined;
  await vault.update<Chat>('chat:' + id, (old) => (old ? (out = { ...old, ...(old.saltSecret || !saltSecret ? {} : { saltSecret }), ...(shield ? { shield: mergeShield(old.shield, shield) } : {}), messages, model, updatedAt: new Date().toISOString() }) : undefined));
  const c = out;
  if (!c) return undefined;
  // only an entry still on the list: a delete that comes right after must not leave a title behind
  await updateIndex((l) => (l.some((x) => x.id === id) ? upsertIndex(l, { id, title: c.title, updatedAt: c.updatedAt, expiresAt: c.expiresAt, ttl: c.ttl }) : l));
  dropSearchCache();
  return c;
}

/** S1c: a stored map only grows (another tab may have added placeholders meanwhile); a placeholder keeps its value. */
export function mergeShield(a: Chat['shield'], b: NonNullable<Chat['shield']>): NonNullable<Chat['shield']> {
  if (!a) return b;
  const entries = [...a.entries];
  for (const e of b.entries) if (!entries.some((x) => x.token === e.token)) entries.push(e);
  const show = b.show ?? a.show, hide = b.hide ?? a.hide;
  return { entries, ...(show?.length ? { show } : {}), ...(hide?.length ? { hide } : {}), ...(a.sent || b.sent ? { sent: true } : {}) };
}

// ---- U-twotabs, U-syncfork: the same chat in two places ----
const msgKey = (m: Msg) => `${m.role}|${m.at}`;
/** True when `a` has a message that `b` does not have. */
export function hasMore(a: Msg[], b: Msg[]): boolean {
  const have = new Set(b.map(msgKey));
  return a.some((m) => !have.has(msgKey(m)));
}
/** What another tab did to this chat since this tab read it: the stored copy when it has messages this one lacks, or
 *  'gone' when it was deleted (`listed`: this tab knows it was stored). Undefined when this copy is current. */
export async function changedElsewhere(c: Chat, listed: boolean): Promise<Chat | 'gone' | undefined> {
  if (c.incognito || !c.messages.length) return undefined;
  const s = await load(c.id);
  if (!s) return listed ? 'gone' : undefined;
  return hasMore(s.messages, c.messages) ? s : undefined;
}
const answerLock = (id: string) => `r0:answer:${id}`;
/** Runs one answer of a chat while other tabs can see that it is being written. */
export async function whileAnswering<T>(id: string, job: () => Promise<T>): Promise<T> {
  const locks = (globalThis as any).navigator?.locks;
  answersHere++;
  try { return await (locks?.request ? locks.request(answerLock(id), { ifAvailable: true }, job) : job()); } finally { answersHere--; }
}
let answersHere = 0;
/** True while an answer is being written in this or another tab. A sync round waits: it could replace the stored chat
 *  under the answer, which is then saved over it. */
export async function anyAnswering(): Promise<boolean> {
  if (answersHere) return true;
  const locks = (globalThis as any).navigator?.locks;
  try { return !!locks?.query && ((await locks.query()).held ?? []).some((l: { name: string }) => l.name.startsWith('r0:answer:')); } catch { return false; }
}
/** True while another tab is writing an answer into this chat (this tab asks only when it is not answering itself). */
export async function answeredElsewhere(id: string): Promise<boolean> {
  const locks = (globalThis as any).navigator?.locks;
  if (!locks?.query) return false;
  try { return ((await locks.query()).held ?? []).some((l: { name: string }) => l.name === answerLock(id)); } catch { return false; }
}

/** Changes only the timer of a stored chat (its messages may be in the middle of being answered). */
export async function setTimer(id: string, ttl: Ttl): Promise<Chat | undefined> {
  let out: Chat | undefined;
  await vault.update<Chat>('chat:' + id, (old) => {
    if (!old) return undefined;
    const { expiresAt, ...rest } = old;
    return (out = { ...rest, ttl, updatedAt: new Date().toISOString(), ...(ttl ? { expiresAt: expiryOf(old.createdAt, ttl) } : {}) });
  });
  const c = out;
  if (!c) return undefined;
  await updateIndex((l) => (l.some((x) => x.id === id) ? upsertIndex(l, { id, title: c.title, updatedAt: c.updatedAt, expiresAt: c.expiresAt, ttl: c.ttl }) : l));
  dropSearchCache();
  return c;
}
/** U-memory: changes only a stored chat's memory notes (picked again for an edited first question, or left out). */
export async function setMemory(id: string, memory: ChatMemory[] | undefined, off = false): Promise<void> {
  let out: Chat | undefined;
  await vault.update<Chat>('chat:' + id, (old) => {
    if (!old) return undefined;
    const { memory: _m, memoryOff: _o, ...rest } = old;
    return (out = { ...rest, ...(memory?.length ? { memory } : {}), ...(off ? { memoryOff: true } : {}), updatedAt: new Date().toISOString() });
  });
  const c = out;
  if (!c) return;
  await updateIndex((l) => (l.some((x) => x.id === id) ? upsertIndex(l, { id, title: c.title, updatedAt: c.updatedAt, expiresAt: c.expiresAt, ttl: c.ttl }) : l));
  dropSearchCache();
}
/** U-r0guide: change (or remove) the persona of a stored chat; it applies from the next message on. */
export async function setPersona(id: string, persona: ChatPersona | undefined): Promise<void> {
  let out: Chat | undefined;
  await vault.update<Chat>('chat:' + id, (old) => {
    if (!old) return undefined;
    const { persona: _p, ...rest } = old;
    return (out = { ...rest, ...(persona ? { persona } : {}), updatedAt: new Date().toISOString() });
  });
  const c = out;
  if (!c) return;
  await updateIndex((l) => (l.some((x) => x.id === id) ? upsertIndex(l, { id, title: c.title, updatedAt: c.updatedAt, expiresAt: c.expiresAt, ttl: c.ttl }) : l));
  dropSearchCache();
}
export const expiryOf = (createdAt: string, ttl: Exclude<Ttl, null>) => new Date(Date.parse(createdAt) + TTL_MS[ttl]).toISOString();
export async function exists(id: string): Promise<boolean> { return !!(await vault.get('chat:' + id)); }

// ---- organize: pins, folders, rename (all inside the encrypted vault) ----

async function patchIndex(id: string, f: (x: ChatIndexItem) => ChatIndexItem): Promise<void> {
  const at = new Date().toISOString();
  await updateIndex((l) => l.map((x) => (x.id === id ? { ...f(x), metaAt: at } : x)));
}
export async function setPinned(id: string, pinned: boolean): Promise<void> {
  await patchIndex(id, (x) => { const y = { ...x }; if (pinned) y.pinned = true; else delete y.pinned; return y; });
}
export async function setFolder(id: string, folder: string | undefined): Promise<void> {
  await patchIndex(id, (x) => { const y = { ...x }; if (folder) y.folder = folder; else delete y.folder; return y; });
}
export async function rename(id: string, title: string): Promise<void> {
  const t = title.replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!t) return;
  await vault.update<Chat>('chat:' + id, (old) => (old ? { ...old, title: t } : undefined));
  await patchIndex(id, (x) => ({ ...x, title: t }));
  dropSearchCache();
}
export async function putFolders(list: Folder[]): Promise<void> { await vault.update<Folder[]>('folders', () => list); }
/** U-listrace: every change of the folder list reads and writes in one step, so a sync round cannot drop it. */
async function changeFolders(change: (l: Folder[]) => Folder[]): Promise<void> { await vault.update<Folder[]>('folders', (old) => change(old ?? [])); }
/** Ids of folders deleted on this device (sync passes deletions on). */
export async function removedFolders(): Promise<string[]> { return (await vault.get<string[]>('folders-removed')) ?? []; }
export async function folders(): Promise<Folder[]> { return (await vault.get<Folder[]>('folders')) ?? []; }
export async function addFolder(name: string): Promise<Folder | undefined> {
  const n = cleanName(name);
  if (!n) return undefined;
  const f: Folder = { id: bytesToHex(randomBytes(6)), name: n, at: new Date().toISOString() };
  await changeFolders((l) => [...l, f]);
  return f;
}
export async function renameFolder(id: string, name: string): Promise<void> {
  const n = cleanName(name);
  if (n) await changeFolders((l) => l.map((f) => (f.id === id ? { ...f, name: n, at: new Date().toISOString() } : f)));
}
export async function setFolderPrompt(id: string, prompt: string): Promise<void> {
  const t = prompt.trim();
  await changeFolders((l) => l.map((f) => { if (f.id !== id) return f; const { prompt: _, ...rest } = f; return { ...rest, ...(t ? { prompt: t } : {}), at: new Date().toISOString() }; }));
}
/** A new chat in a folder. It keeps a copy of the folder's instructions, sent like a persona: later edits do not change it. */
export function newChatIn(f: Folder, model: string): Chat {
  return { ...newChat(model), startIn: { id: f.id, name: f.name }, ...(f.prompt ? { persona: { id: 'f-' + f.id, name: f.name, prompt: f.prompt } } : {}) };
}
/** U-branch: a new chat with everything before message `i` of `c`, which stays as it is. It gets its own ids and secrets,
 *  and the start time of the original: its timer must not give a copy a longer life. */
export function branchAt(c: Chat, i: number, titles: string[] = [], folder?: { id: string; name: string }): Chat {
  const n = newChat(c.model, c.ttl);
  const out: Chat = { ...n, ...(c.ttl ? { createdAt: c.createdAt } : {}), messages: c.messages.slice(0, i), ...(c.persona ? { persona: c.persona } : {}), ...(c.memory && i > 0 ? { memory: c.memory } : {}), ...(c.memoryOff ? { memoryOff: true } : {}), ...(c.incognito ? { incognito: true } : {}), ...(folder ? { startIn: { id: folder.id, name: folder.name } } : {}) };
  if (!out.messages.length) return out; // named after its own first message
  const base = c.title.replace(/ \(\d+\)$/, '');
  let k = 2;
  while (titles.includes(`${base} (${k})`)) k++;
  return { ...out, title: `${base} (${k})` };
}
/** Deletes the folder only; its chats move back to the main list. */
export async function removeFolder(id: string): Promise<void> {
  await changeFolders((l) => l.filter((f) => f.id !== id));
  await tombs.markRemoved('folders', [id]);
  await updateIndex((l) => l.map((x) => { if (x.folder !== id) return x; const y = { ...x }; delete y.folder; return y; }));
}

// ---- search: decrypt every chat once into memory (dropped on lock, save or delete) ----
// U-searchstale: a read that was running while something changed is returned once but never kept, so a chat deleted (or
// a vault locked) meanwhile does not stay in memory.
let allCache: Chat[] | undefined;
let cacheGen = 0;
export async function loadAll(): Promise<Chat[]> {
  if (allCache) return allCache;
  const g = cacheGen;
  const out: Chat[] = [];
  for (const i of await index()) { const c = await load(i.id); if (c) out.push(c); }
  if (g === cacheGen) allCache = out;
  return out;
}
export function dropSearchCache() { allCache = undefined; cacheGen++; }

const nonceOf = (c: Chat | undefined): string[] => (c?.messages ?? []).flatMap((m) => (m.verify?.nonce ? [m.verify.nonce] : []));

/** U-share-proof-b: receipt hashes of a chat's answers (compare answers included), for their kept replies. */
const receiptsOf = (c: Chat | undefined): string[] => (c?.messages ?? []).flatMap((m) => [m, ...(m.alt ? [m.alt] : [])]).flatMap((m) => (m.receipt?.receiptHash ? [m.receipt.receiptHash] : []));

export async function remove(id: string): Promise<void> {
  dropSearchCache();
  const old = await load(id).catch(() => undefined);
  const nonces = nonceOf(old), replies = receiptsOf(old);
  await vault.del('chat:' + id);
  await updateIndex((l) => l.filter((x) => x.id !== id));
  dropSearchCache();
  if (nonces.length) await forgetUnused(nonces).catch(() => {});
  if (replies.length) await forgetReplies(replies).catch(() => {});
}

/** U-evgone: evidence records the deleted chat pointed at, unless another stored chat (a copy, or a chat checked in the
 *  same round) still points at them. */
async function forgetUnused(nonces: string[]): Promise<void> {
  const still = new Set<string>();
  for (const id of await storedChatIds()) for (const n of nonceOf(await load(id).catch(() => undefined))) still.add(n);
  await forgetEvidence(nonces.filter((n) => !still.has(n)));
}

/** Ids of stored chats, from the vault itself (not the list), so a chat missing from the list is still found. */
async function storedChatIds(): Promise<string[]> { return (await vault.keys()).filter((k) => k.startsWith('chat:')).map((k) => k.slice(5)); }

export async function removeAll(): Promise<void> {
  dropSearchCache();
  for (const id of new Set([...(await index()).map((c) => c.id), ...(await storedChatIds())])) await vault.del('chat:' + id);
  await updateIndex(() => []);
  await forgetEvidence('all').catch(() => {});
  await forgetReplies('all').catch(() => {});
}

/** Deletes expired disappearing chats. Returns how many were deleted. Review 97b: also chats that are stored but
 *  missing from the list (each chat's own expiry decides), so a lost list entry cannot keep one past its timer; a
 *  stored chat that is still current is put back on the list. */
export async function sweep(now = Date.now()): Promise<number> {
  let n = 0;
  const listed = await index();
  for (const c of listed) if (c.expiresAt && Date.parse(c.expiresAt) <= now) { await remove(c.id); n++; }
  const known = new Set(listed.map((c) => c.id));
  for (const id of await storedChatIds()) {
    if (known.has(id)) continue;
    const c = await load(id);
    if (!c) continue;
    if (c.ttl && (!c.expiresAt || !(Date.parse(c.expiresAt) > now))) { await remove(id); n++; }
    else await updateIndex((l) => (l.some((x) => x.id === id) ? l : upsertIndex(l, { id, title: c.title, updatedAt: c.updatedAt, expiresAt: c.expiresAt, ttl: c.ttl }))); // put it back on the list
  }
  return n;
}

/** Everything a backup can hold, read from the vault (the caller picks what goes in). */
export async function backupSource(): Promise<{ index: ChatIndexItem[]; chats: Chat[]; folders: Folder[]; personas: Persona[] }> {
  const idx = await index();
  const all: Chat[] = [];
  for (const i of idx) { const c = await load(i.id); if (c) all.push(c); }
  return { index: idx, chats: all, folders: await folders(), personas: (await vault.get<Persona[]>('personas')) ?? [] };
}
/** Writes a merged backup (see backup.ts merge). */
/** U-restorerace: the merge was worked out from a copy read seconds earlier (reading every chat, the passphrase). Other
 *  tabs, sync or an answer finishing may have changed things since, so this writes only what the restore adds: a chat
 *  only if the stored one is still older, its list entry only, and folders and personas this device still lacks. A
 *  disappearing timer on the stored chat stays as it is (U-restoretimer). Returns the ids written. */
export async function applyRestore(m: { index: ChatIndexItem[]; write: Chat[]; folders: Folder[]; personas: Persona[]; newFolders?: Folder[]; newPersonas?: Persona[] }): Promise<Set<string>> {
  dropSearchCache();
  const done = new Set<string>();
  for (const c of m.write) {
    const { incognito, ...rest } = c;
    await vault.update<Chat>('chat:' + c.id, (old) => {
      if (old && old.updatedAt >= rest.updatedAt) return undefined;
      done.add(c.id);
      if (!old?.ttl) return rest;
      const { expiresAt, ...body } = rest;
      return { ...body, createdAt: old.createdAt, ttl: old.ttl, ...(old.expiresAt ? { expiresAt: old.expiresAt } : {}) };
    });
  }
  const entries = new Map(m.index.filter((i) => done.has(i.id)).map((i) => [i.id, i]));
  if (entries.size) await updateIndex((l) => {
    const out = l.map((x) => {
      const e = entries.get(x.id); if (!e) return x;
      entries.delete(x.id);
      const y: ChatIndexItem = { ...x, ...e, ...(x.pinned || e.pinned ? { pinned: true } : {}), ...(e.folder ?? x.folder ? { folder: e.folder ?? x.folder } : {}) };
      return x.ttl ? { ...y, ttl: x.ttl, ...(x.expiresAt ? { expiresAt: x.expiresAt } : {}) } : y;
    });
    return [...out, ...entries.values()];
  });
  const addNew = <T extends { id: string }>(old: T[] | undefined, add: T[]) => { const have = new Set((old ?? []).map((x) => x.id)); const n = add.filter((x) => !have.has(x.id)); return n.length ? [...(old ?? []), ...n] : undefined; };
  await vault.update<Folder[]>('folders', (old) => addNew(old, m.newFolders ?? m.folders));
  await vault.update<Persona[]>('personas', (old) => addNew(old, m.newPersonas ?? m.personas));
  dropSearchCache();
  return done;
}

/** U-import: adds chats from another app's export, all in one folder. A chat that is already here stays as it is. The
 *  list is written once at the end, so a tab closed halfway leaves only unlisted records, which the next import writes
 *  again. `deleted`: ids sync knows as deleted; such a chat comes back under its next id, or sync would drop it. */
export async function addImported(list: Chat[], folderName: string, nextId: (c: Chat, n: number) => string, deleted: (id: string) => boolean, onProgress?: (done: number) => void): Promise<{ added: number; already: number }> {
  const have = new Set((await index()).map((i) => i.id));
  const add: Chat[] = []; let already = 0;
  for (const c of list) {
    let id = c.id, n = 0;
    while (deleted(id) && !have.has(id)) id = nextId(c, ++n);
    if (have.has(id)) already++; else add.push({ ...c, id });
  }
  if (!add.length) return { added: 0, already };
  for (const [i, c] of add.entries()) { await vault.put('chat:' + c.id, c); if (i % 20 === 0) onProgress?.(i); }
  const folder = (await folders()).find((f) => f.name === folderName) ?? await addFolder(folderName);
  await updateIndex((l) => { const known = new Set(l.map((x) => x.id)); return [...l, ...add.filter((c) => !known.has(c.id)).map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, ttl: null, ...(folder ? { folder: folder.id } : {}) }))]; });
  dropSearchCache();
  return { added: add.length, already };
}

/** Writes a chat that came from another device (sync), with its list entry. */
export async function putSynced(c: Chat, meta: { pinned?: boolean; folder?: string; metaAt?: string }): Promise<void> {
  const { incognito, ...rest } = c;
  await vault.put('chat:' + c.id, rest);
  const entry: ChatIndexItem = { id: c.id, title: c.title, updatedAt: c.updatedAt, ttl: c.ttl ?? null, ...(c.expiresAt ? { expiresAt: c.expiresAt } : {}),
    ...(meta.pinned ? { pinned: true } : {}), ...(meta.folder ? { folder: meta.folder } : {}), ...(meta.metaAt ? { metaAt: meta.metaAt } : {}) };
  await updateIndex((l) => [...l.filter((x) => x.id !== c.id), entry]);
  dropSearchCache();
}

export async function exportAll(): Promise<Blob> {
  const chats: Chat[] = [];
  // Review 97c: disappearing chats stay out of the readable copy, as they stay out of backups and sync; a plain file
  // would outlive the timer the user chose.
  for (const i of await index()) { if (i.ttl || i.expiresAt) continue; const c = await load(i.id); if (c) chats.push(c); }
  const personas = (await vault.get<Persona[]>('personas')) ?? [];
  return new Blob([JSON.stringify({ kind: 'r0-chat-export', v: 1, exportedAt: new Date().toISOString(), chats, personas }, null, 2)], { type: 'application/json' });
}
