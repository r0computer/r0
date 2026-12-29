// Encrypted vault backup: one file you keep, protected by a passphrase only you know. r0 never sees it.
//   file = { kind: 'r0-vault-backup', v: 1, kdf: scrypt (N 2^17, r 8, p 1, random salt), cipher: AES-256-GCM, iv, ct }
//   The header is bound to the ciphertext as additional data, so changing the KDF settings or salt fails decryption.
// Disappearing chats are never put in a backup (a copy would outlive the timer); unspent credits only if asked.
// Restoring merges: missing chats are added, a chat in both keeps the newer copy, folders/personas by id, credit tokens
// de-duplicated (a credit works once; spending it on two devices fails the second time).
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, enc, dec, b64url, b64urlDecode, randomBytes } from '../../../attest/src/bytes.ts';
import type { Chat, ChatIndexItem } from './chats.ts';
import { validFolder, type Folder } from './organize.ts';
import type { Persona } from './personas.ts';
import { valid as validEntry, MAX_ENTRIES, type Entry } from './addressBook.ts';
import { valid as validMemory, MAX_MEMORIES, type Memory } from './memory.ts';
import { cleanChat, cleanIndexItem } from './chatSchema.ts';
import { valid as validConnection, MAX_CONNECTIONS, type Connection } from './connectValid.ts';

export interface BackupData {
  exportedAt: string;
  index: ChatIndexItem[];
  chats: Chat[];
  folders: Folder[];
  personas: Persona[];
  credits?: { issuerKey: string; tokens: string[] };
  /** S1g: bought Shielded credits (their own issuer key), only when credits are asked for */
  shieldedCredits?: { issuerKey: string; tokens: string[] };
  /** NIGHT-1aj: credits bought with real USDC on Base (MAIN2-c, their own issuer key), only when credits are asked for */
  baseCredits?: { issuerKey: string; tokens: string[] };
  /** W5: address book entries (labels and notes) */
  addresses?: Entry[];
  /** U-memory: the user's memory notes */
  memories?: Memory[];
  /** M1b: connections to r0's remote MCP server; their secret can take credits back, so only with credits */
  connections?: Connection[];
}
export interface BackupFile {
  kind: 'r0-vault-backup'; v: 1;
  kdf: { name: 'scrypt'; N: number; r: number; p: number; salt: string };
  cipher: 'AES-256-GCM'; iv: string; ct: string;
}
export class BackupError extends Error {}

export const KDF = { N: 2 ** 17, r: 8, p: 1 };
export const MIN_PASSPHRASE = 12;
const header = (f: Pick<BackupFile, 'kind' | 'v' | 'kdf' | 'cipher'>) => enc.encode(JSON.stringify([f.kind, f.v, f.kdf.name, f.kdf.N, f.kdf.r, f.kdf.p, f.kdf.salt, f.cipher]));

async function keyFrom(pass: string, kdf: BackupFile['kdf'], onProgress?: (p: number) => void): Promise<CryptoKey> {
  // Review 97e: N at most 2^18 (256 MiB with r = 8); a file asking for more could stall or crash the tab.
  if (!kdf || kdf.name !== 'scrypt' || !Number.isSafeInteger(kdf.N) || !Number.isSafeInteger(kdf.p) || typeof kdf.salt !== 'string' || kdf.N > 2 ** 18 || kdf.N < 2 ** 14 || kdf.r !== 8 || kdf.p < 1 || kdf.p > 4) throw new BackupError('This backup uses settings this app does not accept.');
  const raw = await scryptAsync(enc.encode(pass.normalize('NFKC')), b64urlDecode(kdf.salt), { N: kdf.N, r: kdf.r, p: kdf.p, dkLen: 32, onProgress, asyncTick: 25 });
  return crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** A random passphrase: 24 characters from a 31-character alphabet without look-alikes (about 119 bits), in groups of 4. */
export function generatePassphrase(): string {
  const A = 'abcdefghjkmnpqrstuvwxyz23456789'; // 31 characters; bytes >= 248 are dropped so every one is equally likely
  const out: string[] = [];
  while (out.length < 24) for (const b of randomBytes(32)) { if (b < 248 && out.length < 24) out.push(A[b % 31]); }
  return out.join('').replace(/(.{4})(?=.)/g, '$1-');
}

export function passphraseProblem(p: string): string | undefined {
  if (p.length < MIN_PASSPHRASE) return `Use at least ${MIN_PASSPHRASE} characters, or generate one.`;
  if (/^(.)\1+$/.test(p)) return 'Use a passphrase that is not one repeated character.';
  return undefined;
}

export async function seal(data: BackupData, pass: string, o: { onProgress?: (p: number) => void; kdf?: typeof KDF } = {}): Promise<BackupFile> {
  const kdf = { name: 'scrypt' as const, ...(o.kdf ?? KDF), salt: b64url(randomBytes(16)) };
  const f = { kind: 'r0-vault-backup' as const, v: 1 as const, kdf, cipher: 'AES-256-GCM' as const };
  const k = await keyFrom(pass, kdf, o.onProgress);
  const iv = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource, additionalData: header(f) as BufferSource }, k, enc.encode(JSON.stringify(data)) as BufferSource));
  return { ...f, iv: b64url(iv), ct: b64url(ct) };
}

/** Reads a backup file (or an older unencrypted "Export all chats" file, which needs no passphrase). */
export function kindOf(text: string): 'encrypted' | 'plain' | undefined {
  try { const j = JSON.parse(text); return j?.kind === 'r0-vault-backup' ? 'encrypted' : j?.kind === 'r0-chat-export' ? 'plain' : undefined; } catch { return undefined; }
}

/** NIGHT-53a: what a phone keyboard or a notes app may have done to a passphrase typed where it could be seen (Show
 *  on, or written down in Notes): a capital first letter, curly quotes and long dashes (smart punctuation), the space a
 *  word suggestion adds. A restore field hides the text, so the same keys give the plain form. Tried, in this order,
 *  only after the passphrase as typed fails; each try is a full scrypt run. Returns [form, what changed]. */
export function phoneForms(p: string): [string, string][] {
  const first = (s: string, f: (c: string) => string) => { const [c = '', ...rest] = [...s]; return f(c) + rest.join(''); };
  const cap = (s: string) => first(s, (c) => c.toUpperCase());
  const low = (s: string) => first(s, (c) => c.toLowerCase());
  const smart = (s: string) => s.replace(/--/g, '\u2014').replace(/(^|[\s(\[{\u2014-])'/g, '$1\u2018').replace(/'/g, '\u2019').replace(/(^|[\s(\[{\u2014-])"/g, '$1\u201c').replace(/"/g, '\u201d');
  const plain = (s: string) => s.replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'").replace(/[\u201c\u201d\u201e\u201f\u2033]/g, '"').replace(/\u2014/g, '--').replace(/\u2013/g, '-');
  const C = 'a capital first letter', L = 'a small first letter', Q = 'curly quotes or long dashes', P = 'straight quotes and dashes', S = 'a space at the end';
  const all: [string, string][] = [[cap(p), C], [low(p), L], [smart(p), Q], [cap(smart(p)), `${C} and ${Q}`], [plain(p), P], [cap(plain(p)), `${C} and ${P}`], [p + ' ', S], [cap(p) + ' ', `${C} and ${S}`], [p.trim(), 'no space at the start or end']];
  const seen = new Set([p.normalize('NFKC')]);
  return all.filter(([f]) => { const k = f.normalize('NFKC'); if (seen.has(k) || !f) return false; seen.add(k); return true; }).slice(0, 6);
}

export async function open(text: string, pass: string, onProgress?: (p: number) => void): Promise<BackupData> {
  return (await openFile(text, pass, onProgress)).data;
}

/** Opens a backup; when the passphrase as typed fails, tries the forms a phone may have saved (phoneForms) and says
 *  which one opened it. */
export async function openFile(text: string, pass: string, onProgress?: (p: number) => void, onRetry?: (i: number, n: number) => void): Promise<{ data: BackupData; form?: string }> {
  let j: any;
  try { j = JSON.parse(text); } catch { throw new BackupError('This is not an r0 backup file.'); }
  if (j?.kind === 'r0-chat-export') return { data: fromPlainExport(j) };
  if (j?.kind !== 'r0-vault-backup' || j.v !== 1 || j.cipher !== 'AES-256-GCM' || typeof j.iv !== 'string' || typeof j.ct !== 'string' || !j.kdf) throw new BackupError('This is not an r0 backup file, or it is from a newer version of r0.');
  const tries: [string, string | undefined][] = [[pass, undefined], ...phoneForms(pass)];
  let pt: Uint8Array | undefined, form: string | undefined;
  for (let i = 0; i < tries.length && !pt; i++) {
    if (i) onRetry?.(i, tries.length - 1);
    const k = await keyFrom(tries[i][0], j.kdf, onProgress);
    try { pt = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64urlDecode(j.iv) as BufferSource, additionalData: header(j) as BufferSource }, k, b64urlDecode(j.ct) as BufferSource)); form = tries[i][1]; }
    catch { /* next form */ }
  }
  if (!pt) throw new BackupError('Wrong passphrase, or the file was changed.' + (tries.length > 1 ? ' Also tried the ways a phone keyboard may have changed it (capital first letter, curly quotes).' : ''));
  let d: unknown;
  try { d = JSON.parse(dec.decode(pt)); } catch { throw new BackupError('The backup content is not in the expected format.'); }
  return { data: validate(d, 'backup'), form };
}

function fromPlainExport(j: any): BackupData {
  const chats: Chat[] = Array.isArray(j.chats) ? j.chats : [];
  return validate({ exportedAt: j.exportedAt ?? '', chats, index: chats.map((c: any) => ({ id: c?.id, title: c?.title, updatedAt: c?.updatedAt, ttl: c?.ttl ?? null, expiresAt: c?.expiresAt })), folders: [], personas: Array.isArray(j.personas) ? j.personas : [] }, 'export');
}

const str = (x: unknown) => typeof x === 'string';
/** Review 97e: every chat is read strictly (chatSchema.ts); one malformed chat fails the whole file, so a restore never
 *  applies half of a damaged or crafted file. Answers are marked as restored from a file. */
function validate(d: any, kind: 'backup' | 'export', now = Date.now()): BackupData {
  if (!d || typeof d !== 'object' || !Array.isArray(d.chats) || !Array.isArray(d.index)) throw new BackupError('The backup content is not in the expected format.');
  const at = new Date(now).toISOString();
  const chats = d.chats.map((c: unknown) => cleanChat(c, now, { kind, at }));
  if (chats.some((c: unknown) => !c)) throw new BackupError('The backup content is not in the expected format.');
  return {
    exportedAt: str(d.exportedAt) ? d.exportedAt : '',
    chats,
    index: d.index.map((i: unknown) => cleanIndexItem(i, now)).filter(Boolean),
    folders: Array.isArray(d.folders) ? d.folders.filter(validFolder) : [],
    personas: Array.isArray(d.personas) ? d.personas.filter((p: any) => p && str(p.id) && str(p.name) && str(p.prompt) && p.prompt.length <= 100_000) : [],
    ...(Array.isArray(d.addresses) && d.addresses.some(validEntry) ? { addresses: d.addresses.filter(validEntry).slice(0, MAX_ENTRIES) } : {}),
    ...(Array.isArray(d.memories) && d.memories.some(validMemory) ? { memories: d.memories.filter(validMemory).slice(0, MAX_MEMORIES) } : {}),
    ...(Array.isArray(d.connections) && d.connections.some(validConnection) ? { connections: d.connections.filter(validConnection).slice(0, MAX_CONNECTIONS) } : {}),
    credits: cleanCredits(d.credits),
    ...(cleanCredits(d.shieldedCredits) ? { shieldedCredits: cleanCredits(d.shieldedCredits) } : {}),
    ...(cleanCredits(d.baseCredits) ? { baseCredits: cleanCredits(d.baseCredits) } : {}),
  };
}
type Wallet = { issuerKey: string; tokens: string[] };
function cleanCredits(c: any): Wallet | undefined {
  return c && str(c.issuerKey) && Array.isArray(c.tokens) ? { issuerKey: c.issuerKey, tokens: c.tokens.filter((t: unknown) => str(t) && (t as string).length <= 1000) } : undefined;
}

/** What goes into a backup: everything except disappearing chats (and credits unless asked). */
export function pick(all: { index: ChatIndexItem[]; chats: Chat[]; folders: Folder[]; personas: Persona[]; addresses?: Entry[]; memories?: Memory[]; connections?: Connection[]; credits?: Wallet; shieldedCredits?: Wallet; baseCredits?: Wallet }, withCredits: boolean, now = new Date()): BackupData & { skipped: number } {
  const keep = all.chats.filter((c) => !c.ttl && !c.expiresAt);
  const ids = new Set(keep.map((c) => c.id));
  return {
    exportedAt: now.toISOString(), chats: keep, index: all.index.filter((i) => ids.has(i.id)), folders: all.folders, personas: all.personas,
    ...(all.addresses?.length ? { addresses: all.addresses } : {}),
    ...(all.memories?.length ? { memories: all.memories } : {}),
    ...(withCredits && all.credits?.tokens.length ? { credits: all.credits } : {}),
    ...(withCredits && all.connections?.length ? { connections: all.connections } : {}),
    ...(withCredits && all.shieldedCredits?.tokens.length ? { shieldedCredits: all.shieldedCredits } : {}),
    ...(withCredits && all.baseCredits?.tokens.length ? { baseCredits: all.baseCredits } : {}), skipped: all.chats.length - keep.length,
  };
}

export interface MergeResult {
  index: ChatIndexItem[]; write: Chat[]; folders: Folder[]; personas: Persona[];
  /** U-restorerace: only the folders and personas this restore adds (applyRestore writes just these) */
  newFolders: Folder[]; newPersonas: Persona[]; newAddresses?: Entry[];
  /** U-memory: notes this restore adds */
  newMemories?: Memory[];
  /** M1b: connections this restore adds */
  newConnections?: Connection[];
  /** W5: the address book after the merge (undefined: unchanged) */
  addresses?: Entry[];
  /** credit tokens to add (not already on this device) */
  tokens?: string[];
  /** S1g: Shielded credit tokens to add */
  shieldedTokens?: string[];
  /** NIGHT-1aj: credit tokens bought with USDC on Base to add */
  baseTokens?: string[];
  report: { added: number; updated: number; kept: number; expired: number; folders: number; personas: number; credits: number; creditsSkipped: number; addresses?: number; memories?: number; connections?: number;
    /** S1g: Shielded credits added; left out because their key changed; left out because Shielded is not on here */
    shielded?: number; shieldedSkipped?: number; shieldedOff?: number;
    /** NIGHT-1aj: the same for credits bought with USDC on Base */
    base?: number; baseSkipped?: number; baseOff?: number };
}

/** U-restoresync: sync keeps the ids of deleted folders, personas and addresses, and would delete a restored one again.
 *  It comes back under its next id. The id follows from the old one, so restoring twice, or on two devices, adds one. */
export function nextId(id: string, removed: Set<string>): string {
  for (let n = 0; removed.has(id) && n < 100; n++) id = bytesToHex(sha256(enc.encode('r0-restored|' + id))).slice(0, 16);
  return id;
}
/** Merges a backup into what this device has. Pure: the caller writes the result. `removed`: ids deleted here or on a
 *  synced device. */
export function merge(cur: { index: ChatIndexItem[]; folders: Folder[]; personas: Persona[]; addresses?: Entry[]; memories?: Memory[]; connections?: Connection[]; credits?: Wallet; shieldedCredits?: Wallet; baseCredits?: Wallet; removed?: { folders: string[]; personas: string[]; addresses?: string[]; memories?: string[] } }, b: BackupData, issuerKey: string, now = Date.now(), shieldedKey = '', baseKey = ''): MergeResult {
  const r: MergeResult['report'] = { added: 0, updated: 0, kept: 0, expired: 0, folders: 0, personas: 0, credits: 0, creditsSkipped: 0 };
  const index = new Map(cur.index.map((i) => [i.id, i]));
  const bIndex = new Map(b.index.map((i) => [i.id, i]));
  const write: Chat[] = [];
  const folderIds = new Set(cur.folders.map((f) => f.id));
  const folders = [...cur.folders], newFolders: Folder[] = [], newPersonas: Persona[] = [];
  const gone = { folders: new Set(cur.removed?.folders), personas: new Set(cur.removed?.personas), addresses: new Set(cur.removed?.addresses), memories: new Set(cur.removed?.memories) };
  for (const f of b.folders) { const id = nextId(f.id, gone.folders); if (!folderIds.has(id)) { folders.push({ ...f, id }); newFolders.push({ ...f, id }); folderIds.add(id); r.folders++; } }
  for (const c of b.chats) {
    if (c.expiresAt && Date.parse(c.expiresAt) <= now) { r.expired++; continue; } // never bring back an expired chat
    const have = index.get(c.id);
    if (have && have.updatedAt >= c.updatedAt) { r.kept++; continue; }
    // U-restoretimer: a disappearing timer set on this device stays, even when the backup's copy of the chat is newer
    // (it was continued on another device that had no timer): a restore must never make a chat outlive its timer.
    const timer = have?.ttl ? { ttl: have.ttl, expiresAt: have.expiresAt } : undefined;
    if (timer && !(timer.expiresAt && Date.parse(timer.expiresAt) > now)) { r.expired++; continue; }
    const ttl = timer?.ttl ?? c.ttl ?? null, expiresAt = timer ? timer.expiresAt : c.expiresAt;
    const bi = bIndex.get(c.id);
    const inFolder = bi?.folder && nextId(bi.folder, gone.folders);
    const folder = inFolder && folderIds.has(inFolder) ? inFolder : have?.folder;
    index.set(c.id, { id: c.id, title: c.title, updatedAt: c.updatedAt, ttl, ...(expiresAt ? { expiresAt } : {}), ...(bi?.pinned || have?.pinned ? { pinned: true } : {}), ...(folder ? { folder } : {}),
      ...(have ? {} : { metaAt: new Date(now).toISOString() }) }); // newer than a deletion sync may know of, so the chat reaches the other devices too
    const { expiresAt: _drop, ...body } = c;
    write.push({ ...body, ttl, ...(expiresAt ? { expiresAt } : {}), incognito: undefined } as Chat);
    if (have) r.updated++; else r.added++;
  }
  const pIds = new Set(cur.personas.map((p) => p.id));
  const personas = [...cur.personas];
  for (const p of b.personas) { const id = nextId(p.id, gone.personas); if (!pIds.has(id)) { personas.push({ ...p, id }); newPersonas.push({ ...p, id }); pIds.add(id); r.personas++; } }
  // W5: addresses this device does not have yet are added; an address here keeps its own label and note.
  let addresses: Entry[] | undefined, newAddresses: Entry[] | undefined;
  if (b.addresses?.length) {
    const have = new Set((cur.addresses ?? []).map((e) => e.address.toLowerCase()));
    const ids = new Set((cur.addresses ?? []).map((e) => e.id));
    const add = b.addresses.map((e) => ({ ...e, id: nextId(e.id, gone.addresses) })).filter((e) => !have.has(e.address.toLowerCase()) && !ids.has(e.id) && (have.add(e.address.toLowerCase()), true));
    if (add.length) { addresses = [...(cur.addresses ?? []), ...add].slice(0, MAX_ENTRIES); newAddresses = add; r.addresses = add.length; }
  }
  // U-memory: notes this device does not have (same id or same text in the same place) are added.
  let newMemories: Memory[] | undefined;
  if (b.memories?.length) {
    const key = (x: Memory) => x.text + '|' + (x.folder ? nextId(x.folder, gone.folders) : '');
    const ids = new Set((cur.memories ?? []).map((x) => x.id)), have = new Set((cur.memories ?? []).map(key));
    const room = Math.max(0, MAX_MEMORIES - (cur.memories?.length ?? 0));
    const add = b.memories.map((x) => ({ ...x, id: nextId(x.id, gone.memories), ...(x.folder ? { folder: nextId(x.folder, gone.folders) } : {}) }))
      .filter((x) => !ids.has(x.id) && !have.has(key(x)) && (have.add(key(x)), true)).slice(0, room);
    if (add.length) { newMemories = add; r.memories = add.length; }
  }
  // M1b: connections this device does not have (by id).
  let newConnections: Connection[] | undefined;
  if (b.connections?.length) {
    const ids = new Set((cur.connections ?? []).map((x) => x.id));
    const add = b.connections.filter(validConnection).filter((x) => !ids.has(x.id) && (ids.add(x.id), true)).slice(0, Math.max(0, MAX_CONNECTIONS - (cur.connections?.length ?? 0)));
    if (add.length) { newConnections = add; r.connections = add.length; }
  }
  const v = newTokens(cur.credits, b.credits, issuerKey);
  r.credits = v.tokens?.length ?? 0; r.creditsSkipped = v.skipped;
  // S1g: Shielded credits follow the same rule under their own key. With Shielded switched off here there is no key to
  // check them against: they stay in the file (restore it again once Shielded is on), never mixed with Verified credits.
  let shieldedTokens: string[] | undefined;
  if (b.shieldedCredits?.tokens.length) {
    if (!shieldedKey) r.shieldedOff = b.shieldedCredits.tokens.length;
    else {
      const s = newTokens(cur.shieldedCredits, b.shieldedCredits, shieldedKey);
      shieldedTokens = s.tokens;
      if (s.tokens?.length) r.shielded = s.tokens.length;
      if (s.skipped) r.shieldedSkipped = s.skipped;
    }
  }
  // NIGHT-1aj: credits bought with USDC on Base, the same rule under their own key. While those purchases are closed
  // here there is no key: they stay in the file, never mixed with the others.
  let baseTokens: string[] | undefined;
  if (b.baseCredits?.tokens.length) {
    if (!baseKey) r.baseOff = b.baseCredits.tokens.length;
    else {
      const s = newTokens(cur.baseCredits, b.baseCredits, baseKey);
      baseTokens = s.tokens;
      if (s.tokens?.length) r.base = s.tokens.length;
      if (s.skipped) r.baseSkipped = s.skipped;
    }
  }
  return { index: [...index.values()], write, folders, personas, newFolders, newPersonas, newAddresses, addresses, newMemories, ...(newConnections ? { newConnections } : {}), tokens: v.tokens, ...(shieldedTokens ? { shieldedTokens } : {}), ...(baseTokens ? { baseTokens } : {}), report: r };
}
/** Tokens of a backup wallet this device does not hold yet. Tokens of an older issuer key are void (key change). */
function newTokens(cur: Wallet | undefined, b: Wallet | undefined, key: string): { tokens?: string[]; skipped: number } {
  if (!b?.tokens.length) return { skipped: 0 };
  if (b.issuerKey !== key) return { skipped: b.tokens.length }; // from an older credit key: not valid any more
  const have = new Set(cur?.issuerKey === key ? cur.tokens : []);
  const tokens: string[] = [];
  for (const t of b.tokens) if (!have.has(t)) { have.add(t); tokens.push(t); }
  return { tokens, skipped: 0 };
}

export function describe(r: MergeResult['report']): string {
  const parts = [`${r.added} chat${r.added === 1 ? '' : 's'} added`];
  if (r.updated) parts.push(`${r.updated} updated to the newer copy`);
  if (r.kept) parts.push(`${r.kept} already here`);
  if (r.expired) parts.push(`${r.expired} expired disappearing chat${r.expired === 1 ? '' : 's'} left out`);
  if (r.folders) parts.push(`${r.folders} folder${r.folders === 1 ? '' : 's'}`);
  if (r.personas) parts.push(`${r.personas} persona${r.personas === 1 ? '' : 's'}`);
  if (r.memories) parts.push(`${r.memories} memory note${r.memories === 1 ? '' : 's'}`);
  if (r.addresses) parts.push(`${r.addresses} address${r.addresses === 1 ? '' : 'es'}`);
  if (r.connections) parts.push(`${r.connections} connected assistant${r.connections === 1 ? '' : 's'}`);
  if (r.credits) parts.push(`${r.credits} credit${r.credits === 1 ? '' : 's'}`);
  if (r.creditsSkipped) parts.push(`${r.creditsSkipped} credits from an older credit key left out`);
  if (r.shielded) parts.push(`${r.shielded} Shielded credit${r.shielded === 1 ? '' : 's'}`);
  if (r.shieldedSkipped) parts.push(`${r.shieldedSkipped} Shielded credits from an older Shielded key left out`);
  if (r.shieldedOff) parts.push(`${r.shieldedOff} Shielded credits left in the file (Shielded is not switched on here; restore the file again once it is)`);
  if (r.base) parts.push(`${r.base} credit${r.base === 1 ? '' : 's'} paid with USDC on Base`);
  if (r.baseSkipped) parts.push(`${r.baseSkipped} credits paid with USDC on Base from an older key left out`);
  if (r.baseOff) parts.push(`${r.baseOff} credits paid with USDC on Base left in the file (those purchases are not open here; restore the file again once they are)`);
  return parts.join(', ') + '.';
}
