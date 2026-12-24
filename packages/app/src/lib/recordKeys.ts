// SA-ttldisk: a key of its own for each chat record (and for the chat list), kept in one small file in the origin
// private file system (OPFS), so that deleting a chat really deletes it from this device's files.
// Chromium keeps IndexedDB in LevelDB, which deletes by writing a marker: the sealed record of a chat whose disappearing
// timer ended (or that was deleted by hand) stayed in the profile's files until a later compaction, and the vault key
// (on the disk in "Device key only" mode, or given up when the user is made to unlock) still opened it. Now such a
// record is sealed a second time with its own key; the key is removed from this file before the record is deleted, and
// the chat list gets a new key whenever a chat leaves it or is renamed. Replacing an OPFS file writes a new file and
// removes the old one, so a removed key is not left behind in the browser's files.
// Where OPFS files cannot be written, or the browser has no Web Locks, records are sealed with the vault key only, as
// before (docs/security.md says what stays on the disk then).
import { b64url, b64urlDecode, randomBytes } from '../../../attest/src/bytes.ts';
import { oneAtATime } from './keyQueue.ts';
import { shredSupported } from './shred.ts';

export const KEYS_FILE = 'r0-record-keys';
const LEN = 32;
/** One record's keys, newest last; older ones are kept only until the record written with the newest is stored. */
export interface Entry { id: string; key: string }
type KeyMap = Record<string, Entry[]>;

/** The file is there but cannot be read as a key file: it is left as it is (keys in it may still open records), and
 *  writes are sealed with the vault key only, so the app keeps saving. */
export class DamagedKeys extends Error { constructor() { super('The record key file on this device is damaged.'); } }

let supported: Promise<boolean> | undefined;
/** True when this browser can keep the key file and lock it between tabs. */
export function available(): Promise<boolean> {
  return (supported ??= (async () => !!(globalThis as any).navigator?.locks?.request && (await shredSupported()))().catch(() => false));
}
async function root(): Promise<FileSystemDirectoryHandle> { return navigator.storage.getDirectory(); }

/** Reads the file. A missing file is an empty map; any other failure throws, so a write never replaces keys it could
 *  not read. */
export async function readFile(): Promise<KeyMap> {
  let f: FileSystemFileHandle;
  try { f = await (await root()).getFileHandle(KEYS_FILE); }
  catch (e: any) { if (e?.name === 'NotFoundError') return {}; throw e; }
  const text = await (await f.getFile()).text();
  if (!text) return {};
  let m: any;
  try { m = JSON.parse(text); } catch { throw new DamagedKeys(); }
  if (!m || typeof m !== 'object' || Array.isArray(m) || m.v !== 1 || !m.k || typeof m.k !== 'object' || Array.isArray(m.k)) throw new DamagedKeys();
  return m.k as KeyMap;
}
async function writeFile(k: KeyMap): Promise<void> {
  const f = await (await root()).getFileHandle(KEYS_FILE, { create: true });
  const w = await (f as any).createWritable(); // a new file, moved over the old one when closed
  await w.write(JSON.stringify({ v: 1, k }));
  await w.close();
}

let cache: KeyMap = {};
/** Raw key bytes for record `name` with key id `id`, or undefined when it is not (or no longer) in the file. */
export async function keyFor(name: string, id: string): Promise<Uint8Array | undefined> {
  let e = cache[name]?.find((x) => x.id === id);
  if (!e) { try { cache = await readFile(); } catch { return undefined; } e = cache[name]?.find((x) => x.id === id); }
  return e ? b64urlDecode(e.key) : undefined;
}

/** Runs `write` with the key that record `name` must be sealed with now, in one step with every other change of the
 *  file (this tab and other tabs). `fresh`: a new key; the older ones are removed only once `write` says the record
 *  was stored with the new one (true), so a dropped or failed write never leaves the stored record without its key. */
export function withKey(name: string, fresh: boolean, write: (e: { id: string; key: Uint8Array }) => Promise<boolean>): Promise<boolean> {
  return oneAtATime('record-keys', async () => {
    const k = await readFile();
    let list = k[name] ?? [];
    if (fresh || !list.length) {
      list = [...list, { id: b64url(randomBytes(6)), key: b64url(randomBytes(LEN)) }];
      await writeFile({ ...k, [name]: list });
    }
    const last = list[list.length - 1];
    cache = { ...k, [name]: list };
    const stored = await write({ id: last.id, key: b64urlDecode(last.key) });
    if (stored && list.length > 1) { cache = { ...k, [name]: [last] }; await writeFile(cache); }
    return stored;
  });
}

/** Removes the keys of `name` (before its record is deleted), then runs `after`. */
export function dropKey<T>(name: string, after: () => Promise<T>): Promise<T> {
  return oneAtATime('record-keys', async () => {
    const k = await readFile();
    if (k[name]) { delete k[name]; await writeFile(k); }
    cache = k;
    return after();
  });
}

/** Deletes the whole file (wipe and panic). True when it is gone or was never there. */
export async function dropAll(): Promise<boolean> {
  cache = {};
  try { await (await root()).removeEntry(KEYS_FILE); return true; }
  catch (e: any) { return e?.name === 'NotFoundError' || !(await available()); }
}

/** Test hook: forget the cached map and the support check. */
export function _reset() { cache = {}; supported = undefined; }
