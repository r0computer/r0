// SA-wipedisk: the second part of the vault key, kept in its own small file so that erasing it really erases the vault.
// Chromium keeps IndexedDB in LevelDB, which deletes by writing a marker: after a panic wipe the old records and a
// device key stayed in the profile's files (until a later compaction), and the whole vault could be read back from
// them. A file in the origin private file system (OPFS) is a separate file the browser unlinks at once. The vault key
// mixes in these 32 random bytes, so once this file is gone, whatever IndexedDB leaves behind cannot be decrypted.
// Where OPFS cannot be written (private windows, older Safari versions), vaults keep the earlier key (no shred).
import { randomBytes } from '../../../attest/src/bytes.ts';

export const SHRED_FILE = 'r0-vault-shred';
const LEN = 32;

async function root(): Promise<FileSystemDirectoryHandle | undefined> {
  try { return await navigator.storage?.getDirectory?.(); } catch { return undefined; }
}
/** True when this browser can keep the shred file (OPFS with createWritable). */
export async function shredSupported(): Promise<boolean> {
  if (typeof FileSystemFileHandle === 'undefined' || typeof (FileSystemFileHandle.prototype as any).createWritable !== 'function') return false;
  return !!(await root());
}
/** The stored secret, or undefined when there is none (or it is not exactly 32 bytes). */
export async function readShred(): Promise<Uint8Array | undefined> {
  try {
    const f = await (await root())?.getFileHandle(SHRED_FILE);
    if (!f) return undefined;
    const b = new Uint8Array(await (await f.getFile()).arrayBuffer());
    return b.length === LEN ? b : undefined;
  } catch { return undefined; }
}
/** Writes a new secret, replacing any file there, and reads it back. Undefined when it could not be kept: the caller
 *  then makes a vault without one. Call only under shredLock, and only when no vault relies on the current file. */
export async function writeShred(): Promise<Uint8Array | undefined> {
  if (!(await shredSupported())) return undefined;
  try {
    const s = randomBytes(LEN);
    const f = await (await root())!.getFileHandle(SHRED_FILE, { create: true });
    const w = await (f as any).createWritable();
    await w.write(s);
    await w.close();
    const back = await readShred();
    return back && back.every((x, i) => x === s[i]) ? s : undefined;
  } catch { return undefined; }
}
/** Deletes the secret. True when it is gone (or was never there). */
export async function dropShred(): Promise<boolean> {
  const d = await root();
  if (!d) return true;
  try { await d.removeEntry(SHRED_FILE); return true; }
  catch (e: any) { return e?.name === 'NotFoundError'; }
}
/** Runs `f` while no other r0 tab is making or replacing the secret (Web Locks; one tab at a time). Undefined when the
 *  browser has no Web Locks: the caller must then not replace a secret. */
export async function shredLock<T>(f: () => Promise<T>): Promise<T | undefined> {
  const locks = (navigator as any).locks;
  if (!locks?.request) return undefined;
  return locks.request('r0-vault-shred', { mode: 'exclusive' }, f);
}
