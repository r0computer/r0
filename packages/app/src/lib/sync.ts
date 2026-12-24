// Encrypted sync, app side: the sync code and state live in the vault; records travel through the OHTTP relay.
// What syncs: chats (with receipts, pins, folder and title), the folder list, personas, the address book (W5) and memory notes.
// Also: the key log head each device last accepted, so your devices check each other's (deviceHeads.ts).
// What never syncs: disappearing chats, incognito chats, credits (bearer tokens; spending one on two devices
// would fail), settings.
import * as vault from './vault.ts';
import * as chats from './chats.ts';
import * as personas from './personas.ts';
import * as memory from './memory.ts';
import * as book from './addressBook.ts';
import { ohttpJson } from '../../../attest/src/client.ts';
import { syncKeys, newSyncCode, parseCode, formatCode, sealRecord, type SyncPlain } from '../../../attest/src/sync.ts';
import { syncOnce, type LocalStore, type LocalItem, type SyncState, type SyncResult } from './syncEngine.ts';
import { ohttp, type Config } from './api.ts';
import { validFolder, type Folder } from './organize.ts';
import { myHead, others, updateOthers, validDeviceHead, type DeviceHead } from './deviceHeads.ts';
const HEAD_SLOT = 'keylog-head:';
import { forgetKeyLog } from './keyLog.ts';
import * as tombs from './tombstones.ts';
import { cleanChat, okDate } from './chatSchema.ts';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, randomBytes } from '../../../attest/src/bytes.ts';

const KEY = 'sync';
export type SyncRound = SyncResult;
export interface SyncInfo { code: string; state: SyncState; since: string; lastAt?: string; lastError?: string; last?: Omit<SyncResult, 'state' | 'deletedNames'> }

export async function info(): Promise<SyncInfo | undefined> { return vault.get<SyncInfo>(KEY); }

const byId = <T extends { id: string }>(a: T[]) => [...a].sort((x, y) => x.id.localeCompare(y.id));
/** A merged list on the wire. `removedAt` (SA-syncreplay): when each id was deleted; older app versions ignore it. */
const listData = <T extends { id: string }>(items: T[], removed: string[], at: tombs.When = {}) => {
  const k = tombs.keepNewest(removed, at);
  return { items: byId(items), removed: k.ids, ...(Object.keys(k.at).length ? { removedAt: k.at } : {}) };
};

/** Union by id (the newer entry wins), minus ids deleted on any device. Undefined when nothing changes here.
 *  SA-syncreplay: the ids of deleted items are bounded by deletion time (tombstones.ts), never alphabetically. */
export function mergeLists<T extends { id: string }>(items: T[], removed: string[], remote: unknown, valid: (x: unknown) => boolean, time: (x: T) => string, at: tombs.When = {}): { items: T[]; removed: string[]; removedAt: tombs.When } | undefined {
  const r = remote as { items?: unknown[]; removed?: unknown[]; removedAt?: unknown };
  if (!r || !Array.isArray(r.items) || !Array.isArray(r.removed)) return undefined;
  const gone = new Set([...removed, ...r.removed.filter((x): x is string => typeof x === 'string' && x.length <= 64)]);
  const when = tombs.joinWhen(at, tombs.cleanWhen(r.removedAt));
  const map = new Map(items.map((x) => [x.id, x]));
  for (const x of r.items.filter(valid) as T[]) { const h = map.get(x.id); if (!h || time(x) > time(h)) map.set(x.id, x); }
  const next = listData([...map.values()].filter((x) => !gone.has(x.id)), [...gone], when);
  return JSON.stringify(next) === JSON.stringify(listData(items, removed, at)) ? undefined : { items: next.items, removed: next.removed, removedAt: next.removedAt ?? {} };
}

const itemTime = (x: chats.ChatIndexItem) => (x.metaAt && x.metaAt > x.updatedAt ? x.metaAt : x.updatedAt);
/** U-listrace: merges a list from another device in one read-and-write step. True when something changed here. */
async function applyList<T extends { id: string }>(key: string, remote: unknown, valid: (x: unknown) => boolean, time: (x: T) => string, max = Infinity): Promise<boolean> {
  const removed = (await vault.get<string[]>(tombs.removedKey(key))) ?? [], at = await tombs.removedAt(key);
  let m: { items: T[]; removed: string[]; removedAt: tombs.When } | undefined;
  await vault.update<T[]>(key, (old) => { m = mergeLists<T>(old ?? [], removed, remote, valid, time, at); return m?.items.slice(0, max); });
  if (m) await tombs.store(key, m.removed, m.removedAt);
  return !!m;
}

/** U-syncfork: a chat continued on two devices before they synced. One copy stays under the chat's id; messages only the
 *  other copy has would be lost on every device, so that copy is kept as a chat of its own. Its id follows from its
 *  content: a round that is repeated after an error, or a second device that notices too, makes no further copy. */
let kept: string[] = [];
async function keepOther(loser: chats.Chat, winner: chats.Chat, meta: { folder?: string }): Promise<void> {
  if (!chats.hasMore(loser.messages, winner.messages)) return;
  const id = bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([loser.id, loser.messages.map((m) => [m.role, m.at])])))).slice(0, 16);
  if (await chats.exists(id)) return;
  const title = `${loser.title.slice(0, 66)} (other copy)`;
  await chats.putSynced({ ...loser, id, title, cacheSecret: bytesToHex(randomBytes(32)), saltSecret: bytesToHex(randomBytes(32)) }, meta);
  kept.push(title);
}
const eligible = (x: chats.ChatIndexItem) => !x.ttl && !x.expiresAt;

export const store: LocalStore = {
  async snapshot() {
    const out: LocalItem[] = [];
    for (const x of await chats.index()) {
      if (!eligible(x)) continue;
      const c = await chats.load(x.id);
      if (c) out.push({ name: 'chat:' + x.id, updatedAt: itemTime(x), data: { chat: c, pinned: !!x.pinned, folder: x.folder, title: x.title } });
    }
    // lists are merged, not versioned: no updatedAt, the engine compares content
    out.push({ name: 'folders', data: listData(await chats.folders(), await chats.removedFolders(), await tombs.removedAt('folders')) });
    out.push({ name: 'personas', data: listData((await vault.get<personas.Persona[]>('personas')) ?? [], await personas.removedIds(), await tombs.removedAt('personas')) });
    out.push({ name: 'addressbook', data: listData((await vault.get<book.Entry[]>('addressbook')) ?? [], await book.removedIds(), await tombs.removedAt('addressbook')) });
    out.push({ name: 'memories', data: listData((await vault.get<memory.Memory[]>('memories')) ?? [], await memory.removedIds(), await tombs.removedAt('memories')) });
    const mine = await myHead();
    const heads = (await others()).filter((x) => x.id !== mine?.id);
    out.push({ name: 'keylog-heads', data: listData(mine ? [...heads, mine] : heads, []) }); // older app versions read this
    // Review 97d: each device also has a record of its own, so the server cannot drop one device's head by replaying
    // an older copy of the shared list; it can only withhold new ones, which shows as a head that stops advancing.
    if (mine) out.push({ name: HEAD_SLOT + mine.id, data: mine });
    return out;
  },
  async apply(p: SyncPlain, base?: { u: string }) {
    if (p.name === 'folders') return (await applyList<Folder>('folders', p.data, validFolder, (f) => f.at ?? '')) ? 'applied' : 'same';
    if (p.name === 'personas') return (await applyList<personas.Persona>('personas', p.data, (x: any) => typeof x?.id === 'string' && typeof x.prompt === 'string' && typeof x.name === 'string', (x) => x.updatedAt ?? '')) ? 'applied' : 'same';
    if (p.name === 'memories') return (await applyList<memory.Memory>('memories', p.data, memory.valid, (x) => x.updatedAt, memory.MAX_MEMORIES)) ? 'applied' : 'same';
    if (p.name === 'addressbook') return (await applyList<book.Entry>('addressbook', p.data, book.valid, (x) => x.updatedAt, book.MAX_ENTRIES)) ? 'applied' : 'same';
    if (p.name === 'keylog-heads') {
      const mine = await myHead();
      let changed = false;
      await updateOthers((list) => {
        const local = list.filter((x) => x.id !== mine?.id);
        const m = mergeLists(mine ? [...local, mine] : local, [], p.data, validDeviceHead, (x: DeviceHead) => x.at);
        changed = !!m;
        return m ? m.items.slice(-20) : undefined;
      });
      if (!changed) return 'same';
      forgetKeyLog(); // the next check compares the new heads
      return 'applied';
    }
    if (p.name.startsWith(HEAD_SLOT)) {
      // Review 98a: a device that turned sync off deletes its head record; stop comparing with it.
      if (p.deleted) {
        const gone = p.name.slice(HEAD_SLOT.length);
        let changed = false;
        await updateOthers((list) => (list.some((y) => y.id === gone) ? ((changed = true), list.filter((y) => y.id !== gone)) : undefined));
        return changed ? 'applied' : 'same';
      }
      const x = p.data as DeviceHead, mine = await myHead();
      // a head dated more than a day ahead would pin this device's newest head and hide later ones
      if (!validDeviceHead(x) || p.name !== HEAD_SLOT + x.id || x.id === mine?.id || !okDate(x.at, Date.now())) return 'same';
      let changed = false;
      await updateOthers((list) => {
        const have = list.find((y) => y.id === x.id);
        if (have && have.at >= x.at) return undefined; // keep the newest head seen from each device
        changed = true;
        return [...list.filter((y) => y.id !== x.id), x].slice(-20);
      });
      if (!changed) return 'same';
      forgetKeyLog();
      return 'applied';
    }
    if (!p.name.startsWith('chat:')) return 'same';
    const id = p.name.slice(5);
    if (!/^[0-9a-f]{1,64}$/.test(id)) return 'same';
    const have = (await chats.index()).find((x) => x.id === id);
    if (p.deleted) {
      if (!have) return 'same';
      if (itemTime(have) > p.updatedAt) return 'older';
      await chats.remove(id);
      return 'applied';
    }
    if (have && itemTime(have) === p.updatedAt) return 'same';
    const older = !!have && itemTime(have) > p.updatedAt;
    const d = p.data as { chat: unknown; pinned?: unknown; folder?: unknown; title?: unknown };
    // Review 97e: read strictly (chatSchema.ts); disappearing chats never sync, and a date far ahead is refused.
    const c = cleanChat(d?.chat);
    if (!c || c.id !== id || c.ttl || c.expiresAt || !okDate(p.updatedAt, Date.now())) return older ? 'older' : 'rejected';
    const folder = typeof d.folder === 'string' && d.folder.length <= 100 ? d.folder : undefined;
    const theirs = { ...c, title: typeof d.title === 'string' && d.title.length <= 1000 ? d.title : c.title };
    // Changed on both sides since the last common version (an old record replayed by the server is not newer than that).
    if (have && (!base || (itemTime(have) > base.u && p.updatedAt > base.u))) {
      const ours = await chats.load(id);
      if (ours && !ours.ttl && !ours.expiresAt) await (older ? keepOther(theirs, ours, { folder }) : keepOther({ ...ours, title: have.title }, theirs, { folder: have.folder }));
    }
    if (older) return 'older';
    await chats.putSynced(theirs, { pinned: d.pinned === true, folder, metaAt: p.updatedAt > c.updatedAt ? p.updatedAt : undefined });
    return 'applied';
  },
};

/** U-synccode: said when a code from another device leads to no mailbox. */
export const NO_COPY = 'No synced copy was found for this code. Check it for a typo. If it is right, press "Sync now" on your other device first, then try again.';
/** Turns sync on: a new code (first device) or the code from another device. Returns the code to show. With `cfg`, a
 *  code from another device is looked up first: one wrong letter would otherwise start a new, empty mailbox. */
export async function enable(code?: string, cfg?: Config): Promise<string> {
  const c = code ? formatCode(parseCode(code)) : newSyncCode();
  if (code && cfg) {
    const k = syncKeys(c);
    const r = await ohttpJson(ohttp(cfg), 'POST', '/sync/pull', { id: k.id, auth: k.auth, keys: [] });
    if (r.status === 404 || r.status === 403) throw new Error(NO_COPY);
    if (r.status !== 200) throw new Error(r.data?.error ?? `sync could not be reached (${r.status})`);
  }
  halted = false;
  await vault.put(KEY, { code: c, state: { cursor: 0, sent: {} }, since: new Date().toISOString() } satisfies SyncInfo);
  return c;
}

/** Said before a deletion while sync is on. */
export const DELETES_TRAVEL = 'Sync is on, so they are deleted on your other devices too.';
/** Turns sync off on this device; with removeRemote also deletes the encrypted copy on r0's server. */
export async function disable(cfg: Config, removeRemote: boolean): Promise<void> {
  // U-syncoff: a round that is running (they start on their own) is stopped first. It would write its result, and with it
  // the sync code, back after this, and upload everything again after the copy on the server was deleted.
  stopping++;
  try { await settled(10_000); await turnOff(cfg, removeRemote); } finally { stopping--; }
}
async function turnOff(cfg: Config, removeRemote: boolean): Promise<void> {
  const s = await info();
  if (s && removeRemote) await deleteRemote(cfg, s.code);
  else if (s) {
    // Review 98a: this device's key log head record is deleted, so your other devices stop comparing with a device
    // that left (instead of warning after 14 days). Best effort: turning sync off never fails because of it.
    const mine = await myHead();
    if (mine) {
      const k = syncKeys(s.code);
      const at = new Date(Math.max(Date.now(), Date.parse(mine.at) + 1)).toISOString();
      await ohttpJson(ohttp(cfg), 'POST', '/sync/push', { id: k.id, auth: k.auth, records: [sealRecord(k, { name: HEAD_SLOT + mine.id, updatedAt: at, deleted: true })] }).catch(() => {});
    }
  }
  await vault.del(KEY);
}
/** Deletes the mailbox of this sync code on r0's server. Touches nothing on this device (panic wipe uses it too;
 *  retry=false keeps a relay key rotation from reading the vault). */
export async function deleteRemote(cfg: Config, code: string, retry = true): Promise<void> {
  const k = syncKeys(code);
  const r = await ohttpJson(ohttp(cfg, retry), 'POST', '/sync/delete', { id: k.id, auth: k.auth });
  if (r.status !== 200 && r.status !== 404) throw new Error(r.data?.error ?? 'could not delete the synced copy');
}

let running: Promise<SyncResult | undefined> | undefined;
// Review 105a: after a panic (here or in another tab) a round in flight makes no further server call.
let halted = false;
let stopping = 0;
class Stopped extends Error { constructor() { super('sync was turned off'); } }
export function halt() { halted = true; }
/** Review 106: resolves when this tab's round in flight is over, or after `ms`. */
export function settled(ms: number): Promise<void> {
  return Promise.race([(running ?? Promise.resolve()).then(() => {}, () => {}), new Promise<void>((r) => setTimeout(r, ms))]);
}
/** Why a round did not start; not kept as a sync failure. */
export const WAITS = 'An answer is being written. Sync runs when it is complete.';
/** One round (pull, merge, push). Concurrent calls share the round in flight. */
export function run(cfg: Config): Promise<SyncResult | undefined> {
  return (running ??= (async () => {
    if (stopping) return undefined;
    const s = await info();
    if (!s) return undefined;
    // also when another tab turned sync off, or changed the code, while this round runs
    const save = (next: (now: SyncInfo) => SyncInfo) => vault.update<SyncInfo>(KEY, (now) => (now?.code === s.code ? next(now) : undefined));
    if (await chats.anyAnswering()) throw new Error(WAITS);
    kept = [];
    try {
      const r = await syncOnce(syncKeys(s.code), s.state, store, async (path, body) => {
        if (halted) throw new Error('sync stopped: this device was erased');
        if (stopping || (await info())?.code !== s.code) throw new Stopped();
        return ohttpJson(ohttp(cfg), 'POST', path, body);
      });
      if (kept.length) r.kept = kept;
      const { state, deletedNames, ...last } = r;
      await save((now) => ({ ...now, state, lastAt: new Date().toISOString(), lastError: undefined, last }));
      return r;
    } catch (e: any) {
      if (e instanceof Stopped) return undefined;
      await save((now) => ({ ...now, lastError: String(e?.message ?? e).slice(0, 200), lastAt: new Date().toISOString() }));
      throw e;
    }
  })().finally(() => { running = undefined; }));
}
