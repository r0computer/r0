// Encrypted local storage. Everything (chats, credits, receipts) is AES-256-GCM encrypted in IndexedDB with a
// vault key that never leaves the device. Key sources:
//  - passkey: WebAuthn PRF extension output (needs a passkey provider with PRF support)
//  - wallet:  signature of a fixed message by your Ethereum wallet (deterministic RFC 6979 signatures)
//  - device:  random non-extractable key kept in this browser only (protects against r0, not against someone
//             with access to this unlocked device)
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { enc, dec, b64url, b64urlDecode, randomBytes } from '../../../attest/src/bytes.ts';
import { oneAtATime } from './keyQueue.ts';

export type VaultMethod = 'passkey' | 'wallet' | 'device';
interface VaultMeta { method: VaultMethod; credId?: string; address?: string; salt: string; check: string; createdAt: string; /** wallet message version (absent: v1) */ msgV?: 2;
  /** review 97g: set on vaults made since records are bound to their names (informational) */ aad?: 1 }

const DB = 'r0-vault', STORE = 'kv', META = 'meta';
let dbp: Promise<IDBDatabase> | undefined;
// Item 107: the database is created only while a vault is being set up. Opening a missing one anywhere else (the lock
// screen after another tab erased it, or a first visit) is aborted, so an erased vault never comes back empty.
let creating = false;
export class NoVault extends Error { constructor() { super('no vault on this device'); } }
function db(): Promise<IDBDatabase> {
  return (dbp ??= new Promise<IDBDatabase>((res, rej) => {
    // P4b: no fixed version: moving the vault to a passkey commits in an upgrade (version + 1), which closes other tabs.
    const r = indexedDB.open(DB);
    r.onupgradeneeded = (e) => {
      if (e.oldVersion === 0 && !creating) { r.transaction?.abort(); return; }
      if (e.oldVersion === 0) { r.result.createObjectStore(STORE); r.result.createObjectStore(META); }
    };
    r.onsuccess = () => {
      watch(r.result);
      res(r.result);
    };
    r.onerror = (e) => { e.preventDefault?.(); rej(r.error?.name === 'AbortError' && !creating ? new NoVault() : plain(r.error)); };
  }).catch((e) => { dbp = undefined; throw e; }));
}
/** U-fulldisk: the browser refused a write because there is no room for it. */
export class StorageFull extends Error { constructor() { super('There is no room left for r0 on this device.'); } }
const plain = (e: DOMException | null) => (e?.name === 'QuotaExceededError' ? new StorageFull() : e ?? new Error('the browser stopped a write to its storage'));
function watch(d: IDBDatabase) {
  // Review 105a: another tab deleting the database (panic) or upgrading it asks this tab to close it. Close at once
  // and lock, so the deletion is not blocked and nothing here writes into a database being erased.
  // Review 110: a deletion (newVersion null) is an erase, not an upgrade: say so, so the tab shows the erased screen.
  d.onversionchange = (e) => { closedElsewhere(e.newVersion === null ? 'erased' : 'closed'); };
  d.onclose = () => forget(d); // the browser dropped the connection (Safari does in the background): open a new one next time
}
let current: IDBDatabase | undefined;
function forget(d: IDBDatabase) { if (current === d) { current = undefined; dbp = undefined; } }
type Closed = 'erased' | 'closed';
const elsewhere = new Set<(why: Closed) => void>();
/** Called when another tab erased the vault ('erased') or closed it for an upgrade ('closed'). */
export function onClosedElsewhere(f: (why: Closed) => void): () => void { elsewhere.add(f); return () => elsewhere.delete(f); }
function closedElsewhere(why: Closed = 'closed') {
  gen++; key = undefined; meta = undefined;
  dbp?.then((d) => d.close(), () => {}); dbp = undefined;
  for (const f of elsewhere) try { f(why); } catch { /* listener */ }
}
/** Item 107: false when the vault database is gone (erased by another tab while this one was frozen or cached).
 *  Asks the browser's list of databases, so it never re-creates one by opening it; true when the browser cannot say. */
export async function stillThere(): Promise<boolean> {
  try {
    const list = await indexedDB.databases?.();
    if (!list || list.some((d) => d.name === DB && (d.version ?? 1) > 0)) return true;
  } catch { return true; }
  // Review 110: not listed. Confirm before acting (a browser's list can be wrong): the gated open fails only when the
  // database really does not exist, and never creates it.
  try { await db(); return true; } catch (e) { return !(e instanceof NoVault); }
}
/** Review 105a: a panic in another tab. Lock, refuse record writes until a new vault is set up, close the database. */
export function erasedElsewhere() { destroyed = true; meta = undefined; closedElsewhere(); }
// Review 98a: after destroy, no record write may re-create the deleted database (until a new vault is set up).
let destroyed = false;
async function tx<T>(store: string, mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  if (destroyed && store === STORE && mode === 'readwrite') throw new Error('vault erased');
  // U-fulldisk: a lost connection is opened again once. Never after a wipe, a lock by another tab or a new vault key
  // (gen): what was sealed before must not be written into the vault that is there now.
  const g = gen, d = await db();
  current = d;
  try { return await once(d, store, mode, f); }
  catch (e: any) {
    if ((e?.name !== 'InvalidStateError' && e?.name !== 'UnknownError') || g !== gen) throw e;
    forget(d);
    const d2 = await db();
    if (g !== gen) throw e;
    current = d2;
    return once(d2, store, mode, f);
  }
}
function once<T>(d: IDBDatabase, store: string, mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const s = t.objectStore(store);
    const r = f(s);
    t.oncomplete = () => res(r ? (r as IDBRequest<T>).result : (undefined as T));
    // A full disk shows up only when the transaction commits: 'abort' and no 'error'. Without this the write never
    // ended, and the lock it holds (keyQueue.ts) stopped this chat in every tab.
    t.onabort = () => rej(plain(t.error));
    t.onerror = () => rej(plain(t.error ?? (r as IDBRequest | undefined)?.error ?? null));
  });
}

// Do not change either text: each is signed to derive wallet-locked vault keys. v1 unlocks vaults made before
// 2026-12-19 (meta without msgV); new vaults use v2.
export const WALLET_MESSAGE_V1 = 'r0 private chat\n\nSign to unlock your encrypted chat history on this device.\nThis signature never leaves your browser and costs nothing.\n\nkey: r0-vault-v1';
export const WALLET_MESSAGE = 'r0 encrypted history\n\nSign to unlock your encrypted chat history on this device.\nThis signature never leaves your browser and costs nothing.\n\nkey: r0-vault-v2';
const PRF_SALT = enc.encode('r0-vault-prf-v1');

let key: CryptoKey | undefined;
let meta: VaultMeta | undefined;

async function aesFrom(ikm: Uint8Array, salt: Uint8Array): Promise<CryptoKey> {
  const raw = hkdf(sha256, ikm, salt, enc.encode('r0 vault aes-256-gcm'), 32);
  return crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
// Review 97g: a record is sealed with its name as additional data ("v2.iv.ct"), so a bound record cannot be moved to
// another name (for example one chat's record put in place of the credits). Records in the older form ("iv.ct",
// also written by a tab still running an older version of the app) are still read, and are re-sealed with their
// names at every unlock (review 98a). Rolling one record back to an older copy of itself stays possible for someone
// who can write to the browser profile.
const aadFor = (name: string) => enc.encode('r0-vault/' + name);
async function seal(k: CryptoKey, data: Uint8Array, name?: string): Promise<string> {
  const iv = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource, ...(name !== undefined ? { additionalData: aadFor(name) as BufferSource } : {}) }, k, data as BufferSource));
  return (name !== undefined ? 'v2.' : '') + b64url(iv) + '.' + b64url(ct);
}
async function open(k: CryptoKey, s: string, name?: string): Promise<Uint8Array> {
  const parts = s.split('.');
  const bound = parts.length === 3 && parts[0] === 'v2';
  const [iv, ct] = bound ? parts.slice(1) : parts;
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64urlDecode(iv) as BufferSource, ...(bound ? { additionalData: aadFor(name ?? '') as BufferSource } : {}) }, k, b64urlDecode(ct) as BufferSource));
}
/** Writes `next` under `name` only if the stored value is still `expect` (one transaction, so a write from another
 *  tab in between is never overwritten). */
function replaceIf(name: string, expect: string, next: string): Promise<void> {
  return tx(STORE, 'readwrite', (st) => { const g = st.get(name); g.onsuccess = () => { if (g.result === expect) st.put(next, name); }; });
}
/** Review 98a: re-seals older records with their names at every unlock. A record that does not decrypt (for example
 *  one left under an erased key) is left alone: it never stops the vault from opening. */
async function migrate(k: CryptoKey): Promise<number> {
  let n = 0;
  for (const name of (await tx<IDBValidKey[]>(STORE, 'readonly', (st) => st.getAllKeys())).map(String)) {
    try {
      const raw = await tx<string | undefined>(STORE, 'readonly', (st) => st.get(name));
      if (typeof raw !== 'string' || raw.startsWith('v2.')) continue;
      await replaceIf(name, raw, await seal(k, await open(k, raw), name));
      n++;
    } catch { /* unreadable record: skipped */ }
  }
  return n;
}

export async function getMeta(): Promise<VaultMeta | undefined> {
  try { return (meta ??= await tx<VaultMeta | undefined>(META, 'readonly', (s) => s.get('vault'))); }
  catch (e) { if (e instanceof NoVault) return undefined; throw e; }
}
export function isUnlocked() { return !!key; }
export function lock() { key = undefined; }

async function finishSetup(k: CryptoKey, m: Omit<VaultMeta, 'check' | 'createdAt'>) {
  destroyed = false; creating = true;
  const full: VaultMeta = { ...m, check: await seal(k, enc.encode('r0-ok')), createdAt: new Date().toISOString(), aad: 1 };
  try { await tx(META, 'readwrite', (s) => s.put(full, 'vault')); } finally { creating = false; } // it exists now
  meta = full; key = k;
}
async function checkKey(k: CryptoKey, m: VaultMeta) {
  try { if (dec.decode(await open(k, m.check)) !== 'r0-ok') throw 0; } catch { throw new Error('This key does not unlock this vault.'); }
  await migrate(k);
  key = k;
}

// ---- passkey (WebAuthn PRF) ----
export async function passkeySupported(): Promise<boolean> {
  return !!(window.PublicKeyCredential && (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable?.().catch(() => false)));
}
async function prfGet(credId?: Uint8Array): Promise<{ out: Uint8Array; id: Uint8Array }> {
  const cred: any = await navigator.credentials.get({ publicKey: { challenge: randomBytes(32) as BufferSource, rpId: location.hostname, userVerification: 'required', allowCredentials: credId ? [{ type: 'public-key', id: credId as BufferSource }] : [], extensions: { prf: { eval: { first: PRF_SALT } } } as any } });
  const r = cred?.getClientExtensionResults?.().prf?.results?.first;
  if (!r) throw new Error('Your passkey provider does not support the PRF extension. Use a wallet or device key instead.');
  return { out: new Uint8Array(r), id: new Uint8Array(cred.rawId) };
}
/** A new passkey and the vault key derived from its PRF output (with a fresh salt). */
async function newPasskeyKey(): Promise<{ k: CryptoKey; credId: string; salt: string }> {
  const cred: any = await navigator.credentials.create({ publicKey: {
    challenge: randomBytes(32) as BufferSource, rp: { name: 'r0', id: location.hostname },
    user: { id: randomBytes(16) as BufferSource, name: 'r0 vault', displayName: 'r0 vault' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    extensions: { prf: { eval: { first: PRF_SALT } } } as any,
  } });
  if (!cred) throw new Error('Passkey creation cancelled');
  let out: Uint8Array | undefined = cred.getClientExtensionResults?.().prf?.results?.first ? new Uint8Array(cred.getClientExtensionResults().prf.results.first) : undefined;
  const id = new Uint8Array(cred.rawId);
  if (!out) out = (await prfGet(id)).out; // some providers only return PRF on get()
  const salt = randomBytes(16);
  return { k: await aesFrom(out, salt), credId: b64url(id), salt: b64url(salt) };
}
export async function setupPasskey(): Promise<void> {
  const { k, credId, salt } = await newPasskeyKey();
  await finishSetup(k, { method: 'passkey', credId, salt });
}

// ---- wallet signature ----
export function hasWallet() { return !!(window as any).ethereum; }
export async function walletSign(message: string): Promise<{ address: string; sig: string }> {
  const eth = (window as any).ethereum;
  if (!eth) throw new Error('No browser wallet found.');
  const [address] = await eth.request({ method: 'eth_requestAccounts' });
  const hexMsg = '0x' + Array.from(enc.encode(message), (b) => b.toString(16).padStart(2, '0')).join('');
  const sig = await eth.request({ method: 'personal_sign', params: [hexMsg, address] });
  return { address, sig };
}
export async function setupWallet(): Promise<void> {
  const a = await walletSign(WALLET_MESSAGE);
  // X6: a smart account (Coinbase Wallet, Base Account) signs with a passkey or a wrapper: longer than 65 bytes and
  // different every time. Say so after the first prompt instead of asking for a second one that cannot help.
  if (a.sig.length !== 132) throw new Error('This wallet is a smart account. Its signatures change every time, so they cannot lock your history. Use a passkey or a device key here; you can still pay with this wallet in Account.');
  const b = await walletSign(WALLET_MESSAGE);
  if (a.sig !== b.sig) throw new Error('Your wallet produces random signatures, so it cannot derive a stable key. Use a passkey or device key.');
  const salt = randomBytes(16);
  await finishSetup(await aesFrom(enc.encode(a.sig), salt), { method: 'wallet', address: a.address.toLowerCase(), salt: b64url(salt), msgV: 2 });
}

// ---- device key ----
export async function setupDevice(): Promise<void> {
  const k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  creating = true;
  try {
    await tx(META, 'readwrite', (s) => s.put(k, 'deviceKey'));
    await finishSetup(k, { method: 'device', salt: '' });
  } finally { creating = false; } // review 110: never left on after a failed setup
}

export async function unlock(): Promise<void> {
  const m = await getMeta();
  if (!m) throw new Error('no vault');
  if (m.method === 'device') return checkKey(await tx<CryptoKey>(META, 'readonly', (s) => s.get('deviceKey')), m);
  if (m.method === 'passkey') { const { out } = await prfGet(b64urlDecode(m.credId!)); return checkKey(await aesFrom(out, b64urlDecode(m.salt)), m); }
  const { sig, address } = await walletSign(m.msgV === 2 ? WALLET_MESSAGE : WALLET_MESSAGE_V1);
  if (address.toLowerCase() !== m.address) throw new Error('Please switch to the wallet ' + m.address);
  return checkKey(await aesFrom(enc.encode(sig), b64urlDecode(m.salt)), m);
}

// Review 97g: bumped by destroy and wipe; a write that started before is dropped instead of re-creating the database
// (with one record under the erased key) after a panic wipe.
let gen = 0;
export const DELETE_WAIT_MS = 5000;
export async function put(k: string, v: unknown): Promise<void> {
  await writeSlot(async () => {
    if (!key) throw new Error('vault locked');
    const g = gen;
    const s = await seal(key, enc.encode(JSON.stringify(v)), k);
    if (g !== gen || !key) return; // the vault was wiped or locked meanwhile: drop the write
    await tx(STORE, 'readwrite', (st) => st.put(s, k));
  });
}
export async function get<T>(k: string): Promise<T | undefined> {
  if (!key) throw new Error('vault locked');
  const s = await tx<string | undefined>(STORE, 'readonly', (st) => st.get(k));
  return s ? JSON.parse(dec.decode(await open(key, s, k))) : undefined;
}
/** Read, change and write one key with no other update of that key in between (this tab and, with Web Locks,
 *  other tabs). `change` returns the new value, or undefined to keep the stored one. Resolves to the stored value.
 *  `change` is synchronous on purpose: calling update for the same key from inside it would wait forever. */
export function update<T>(k: string, change: (old: T | undefined) => T | undefined): Promise<T | undefined> {
  return oneAtATime(`vault:${k}`, async () => {
    const old = await get<T>(k);
    const next = change(old);
    if (next === undefined) return old;
    await put(k, next);
    return next;
  });
}
/** U-midanswer: in the same per-key queue as update, so an update that read the record before the delete cannot write it
 *  back after. */
export function del(k: string): Promise<void> { return oneAtATime(`vault:${k}`, () => writeSlot(async () => { await tx(STORE, 'readwrite', (st) => st.delete(k)); })); }

// ---- P4b: move an unlocked vault to a passkey ----
// Every record is opened with the current key and sealed again with the passkey's key in memory; then all records, the
// new lock and (for a device-key vault) the removal of the old device key are written in ONE IndexedDB upgrade
// transaction: it is all-or-nothing (a crash or closed tab leaves the old vault untouched), and opening the database at
// a higher version makes every other r0 tab close it (they show "closed in another tab" and reload into the passkey).
// Inside that transaction the stored records are compared with the ones read before: if anything changed in between
// (a write from another tab), nothing is written and the move starts over. Writes from this tab wait until it is done.
let rekeying: Promise<void> | undefined;
let writesInFlight = 0;
let drained: (() => void) | undefined;
async function writeSlot<T>(f: () => Promise<T>): Promise<T> {
  while (rekeying) await rekeying.catch(() => {});
  writesInFlight++;
  try { return await f(); } finally { if (--writesInFlight === 0) drained?.(); }
}

export const REKEY_TRIES = 3;
/** Moves this unlocked vault to a new passkey. `onStatus` gets plain progress sentences. */
export async function moveToPasskey(onStatus: (s: string) => void = () => {}): Promise<void> {
  if (!key || !meta) throw new Error('Unlock the vault first.');
  if (meta.method === 'passkey') throw new Error('This vault already uses a passkey.');
  onStatus('Create the passkey in the prompt…');
  const next = await newPasskeyKey();
  await rekeyTo(next.k, { method: 'passkey', credId: next.credId, salt: next.salt }, onStatus);
}

/** Re-seals every record under `k2` and switches the lock to `m2` atomically (exported for tests). */
export async function rekeyTo(k2: CryptoKey, m2: Omit<VaultMeta, 'check' | 'createdAt'>, onStatus: (s: string) => void = () => {}): Promise<void> {
  if (!key || !meta) throw new Error('Unlock the vault first.');
  if (rekeying) throw new Error('A move is already running.');
  let done!: () => void;
  rekeying = new Promise<void>((r) => { done = r; });
  try {
    if (writesInFlight) await new Promise<void>((r) => { drained = r; });
    drained = undefined;
    const m: VaultMeta = { ...m2, check: await seal(k2, enc.encode('r0-ok')), createdAt: meta.createdAt, aad: 1 };
    for (let attempt = 0; attempt < REKEY_TRIES; attempt++) {
      onStatus('Encrypting your history with the passkey…');
      const names = (await tx<IDBValidKey[]>(STORE, 'readonly', (st) => st.getAllKeys())).map(String);
      const before = new Map<string, unknown>(), after = new Map<string, string>();
      for (const name of names) {
        const raw = await tx<unknown>(STORE, 'readonly', (st) => st.get(name));
        before.set(name, raw);
        // A record that does not open (left under an erased key) is carried over as it is: it was unreadable before too.
        try { after.set(name, typeof raw === 'string' ? await seal(k2, await open(key!, raw, name), name) : (raw as string)); } catch { after.set(name, raw as string); }
      }
      onStatus('Saving (other r0 tabs will close)…');
      if (await commitRekey(before, after, m)) { gen++; key = k2; meta = m; return; }
    }
    throw new Error('Your history changed while it was being moved (another r0 tab?). Close other r0 tabs and try again. Nothing was changed.');
  } finally { rekeying = undefined; done(); }
}

function commitRekey(before: Map<string, unknown>, after: Map<string, string>, m: VaultMeta): Promise<boolean> {
  return db().then((d) => new Promise<boolean>((res, rej) => {
    const v = d.version;
    d.close(); dbp = undefined;
    let same = true;
    const r = indexedDB.open(DB, v + 1);
    r.onupgradeneeded = () => {
      const t = r.transaction!;
      const st = t.objectStore(STORE), mt = t.objectStore(META);
      const abort = () => { if (same) { same = false; t.abort(); } };
      const write = () => { for (const [n, x] of after) st.put(x, n); mt.put(m, 'vault'); mt.delete('deviceKey'); };
      const all = st.getAllKeys();
      all.onsuccess = () => {
        const now = all.result.map(String);
        if (now.length !== before.size || now.some((n) => !before.has(n))) return abort();
        let left = now.length;
        if (!left) return write();
        for (const n of now) {
          const g = st.get(n);
          g.onsuccess = () => { if (!same) return; if (g.result !== before.get(n)) return abort(); if (--left === 0) write(); };
        }
      };
    };
    r.onsuccess = () => {
      watch(r.result);
      dbp = Promise.resolve(r.result);
      res(true);
    };
    r.onerror = (e) => { e.preventDefault?.(); dbp = undefined; if (!same) res(false); else rej(r.error); };
  }));
}
export async function keys(): Promise<string[]> { return (await tx<IDBValidKey[]>(STORE, 'readonly', (st) => st.getAllKeys())).map(String); }
/** Deletes everything: chats, credits, receipts and the vault key. */
export async function wipe(): Promise<void> {
  gen++; key = undefined; // review 98a: at once, so a write that starts now is refused instead of landing after the clear
  await tx(STORE, 'readwrite', (st) => st.clear());
  await tx(META, 'readwrite', (st) => st.clear());
  key = undefined; meta = undefined;
}

/** Panic: closes and deletes the whole vault database (not just its records), then forgets the key. */
export async function destroy(): Promise<{ blocked?: boolean }> {
  gen++; key = undefined;
  try { await wipe(); } catch { /* deleting below covers it */ }
  destroyed = true;
  try { (await dbp)?.close(); } catch { /* not open */ }
  dbp = undefined; key = undefined; meta = undefined;
  // Review 105a: wait for the deletion itself. "blocked" means another tab still has the database open; open tabs close
  // it when asked (onversionchange above), so the deletion goes on once they do. Give up waiting after a few seconds.
  // Review 106: say so when the deletion was still waiting on another tab (its records were already cleared above).
  return new Promise((res) => {
    const r = indexedDB.deleteDatabase(DB);
    const t = setTimeout(() => res({ blocked: true }), DELETE_WAIT_MS);
    r.onsuccess = r.onerror = () => { clearTimeout(t); res({}); };
  });
}
