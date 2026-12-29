// Encrypted local storage. Everything (chats, credits, receipts) is AES-256-GCM encrypted in IndexedDB with a
// vault key that never leaves the device. Key sources:
//  - passkey: WebAuthn PRF extension output (needs a passkey provider with PRF support)
//  - wallet:  signature of a fixed message by your Ethereum wallet (deterministic RFC 6979 signatures)
//  - device:  random non-extractable key kept in this browser only (protects against r0, not against someone
//             with access to this unlocked device)
// SA-wipedisk: every method also mixes in 32 random bytes kept in a separate file (shred.ts), so that a panic wipe,
// which deletes that file first, leaves nothing decryptable behind in the browser's database files.
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { enc, dec, b64url, b64urlDecode, randomBytes } from '../../../attest/src/bytes.ts';
import { oneAtATime } from './keyQueue.ts';
import * as shred from './shred.ts';
import * as recordKeys from './recordKeys.ts';
import { walletPersonalSign } from './walletAsk.ts';
import { browserEth } from './browserWallet.ts';

export type VaultMethod = 'passkey' | 'wallet' | 'device';
interface VaultMeta { method: VaultMethod; credId?: string; address?: string; salt: string; check: string; createdAt: string; /** wallet message version (absent: v1) */ msgV?: 2;
  /** review 97g: set on vaults made since records are bound to their names (informational) */ aad?: 1;
  /** SA-wipedisk: the key mixes in the shred file (device: 'deviceKey' is then an HKDF base key) */ shred?: 1 }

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
const join = (a: Uint8Array, b?: Uint8Array) => { if (!b) return a; const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };
/** SA-wipedisk: a device vault with a shred keeps a non-extractable HKDF base key; the AES key needs the shred too. */
const newDeviceBase = () => crypto.subtle.importKey('raw', randomBytes(32) as BufferSource, 'HKDF', false, ['deriveKey']);
const deviceAes = (base: CryptoKey, s: Uint8Array) => crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: s as BufferSource, info: enc.encode('r0 vault device key v2') as BufferSource }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
export const SHRED_MISSING = "This browser's part of the vault key is missing (some of this site's data was cleared), so this history cannot be opened. Restore a backup, or erase it and start again.";
async function shredOf(m: Pick<VaultMeta, 'shred'>): Promise<Uint8Array | undefined> {
  if (!m.shred) return undefined;
  const s = await shred.readShred();
  if (!s) throw new Error(SHRED_MISSING);
  return s;
}
/** A new shred for a new vault (no vault relies on the file then). Undefined where the browser cannot keep one. */
async function freshShred(): Promise<Uint8Array | undefined> {
  return (await shred.shredLock(() => shred.writeShred())) ?? ((navigator as any).locks?.request ? undefined : shred.writeShred());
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
async function fits(k: CryptoKey, m: VaultMeta): Promise<boolean> {
  try { return dec.decode(await open(k, m.check)) === 'r0-ok'; } catch { return false; }
}
const SECP_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
/** NIGHT-2h: the ways wallets write one 65-byte signature: as given first, then lower and upper case, v as 27/28 or
 *  0/1, and s or n - s with v flipped (both valid for the same message and key). Other lengths: as given only. */
export function sigForms(sig: string): string[] {
  const out = [sig];
  const h = sig.slice(2).toLowerCase();
  if (/^[0-9a-f]{130}$/.test(h)) {
    const r = h.slice(0, 64), s = BigInt('0x' + h.slice(64, 128)), v = parseInt(h.slice(128), 16);
    const par = v >= 27 ? v - 27 : v;
    if (par === 0 || par === 1) {
      const s2 = (SECP_N - s).toString(16).padStart(64, '0');
      for (const [ss, p] of [[h.slice(64, 128), par], [s2, 1 - par]] as const)
        for (const vv of [p + 27, p]) {
          const x = r + ss + vv.toString(16).padStart(2, '0');
          out.push('0x' + x, '0x' + x.toUpperCase());
        }
    } else out.push('0x' + h, '0x' + h.toUpperCase());
  }
  return [...new Set(out)];
}
async function checkKey(k: CryptoKey, m: VaultMeta) {
  try { if (dec.decode(await open(k, m.check)) !== 'r0-ok') throw 0; } catch { throw new Error('This key does not unlock this vault.'); }
  await migrate(k);
  key = k;
}

// ---- passkey (WebAuthn PRF) ----
export async function passkeySupported(): Promise<boolean> {
  if (!window.PublicKeyCredential) return false;
  // NIGHT-1f: browsers that list their capabilities (Chrome 133+, Safari 18.4+) say whether PRF works; a passkey made
  // without it cannot lock the vault, so it is not offered. Browsers that do not list it are asked by trying.
  const caps = await (PublicKeyCredential as any).getClientCapabilities?.().catch(() => undefined);
  if (caps && caps['extension:prf'] === false) return false;
  return !!(await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable?.().catch(() => false));
}
/** NIGHT-1f: the passkey app has no PRF extension. Named so the setup screen can drop the passkey choice. */
export const NO_PRF = 'NoPrfError';
function noPrf(made: boolean): Error {
  const e = new Error(made
    ? 'This passkey app cannot lock r0 history (it lacks a needed feature). Nothing was set up or changed; you can delete the unused passkey named "r0 vault" from your passkey list.'
    : 'This passkey app cannot unlock r0 history (it lacks a needed feature). Nothing was changed.');
  e.name = NO_PRF; return e;
}
async function prfGet(credId?: Uint8Array, made = false): Promise<{ out: Uint8Array; id: Uint8Array }> {
  const cred: any = await navigator.credentials.get({ publicKey: { challenge: randomBytes(32) as BufferSource, rpId: location.hostname, userVerification: 'required', allowCredentials: credId ? [{ type: 'public-key', id: credId as BufferSource }] : [], extensions: { prf: { eval: { first: PRF_SALT } } } as any } });
  const r = cred?.getClientExtensionResults?.().prf?.results?.first;
  if (!r) throw noPrf(made);
  return { out: new Uint8Array(r), id: new Uint8Array(cred.rawId) };
}
/** A new passkey and the vault key derived from its PRF output (with a fresh salt). */
async function newPasskeyKey(s?: Uint8Array): Promise<{ k: CryptoKey; credId: string; salt: string }> {
  const cred: any = await navigator.credentials.create({ publicKey: {
    challenge: randomBytes(32) as BufferSource, rp: { name: 'r0', id: location.hostname },
    user: { id: randomBytes(16) as BufferSource, name: 'r0 vault', displayName: 'r0 vault' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    extensions: { prf: { eval: { first: PRF_SALT } } } as any,
  } });
  if (!cred) throw new Error('Passkey creation cancelled');
  const prf = cred.getClientExtensionResults?.().prf;
  let out: Uint8Array | undefined = prf?.results?.first ? new Uint8Array(prf.results.first) : undefined;
  const id = new Uint8Array(cred.rawId);
  // NIGHT-1f: enabled === false means the passkey app has no PRF; a second fingerprint prompt cannot help.
  if (!out && prf?.enabled === false) throw noPrf(true);
  if (!out) out = (await prfGet(id, true)).out; // some providers only return PRF on get()
  const salt = randomBytes(16);
  return { k: await aesFrom(join(out, s), salt), credId: b64url(id), salt: b64url(salt) };
}
export async function setupPasskey(): Promise<void> {
  const s = await freshShred();
  const { k, credId, salt } = await newPasskeyKey(s);
  await finishSetup(k, { method: 'passkey', credId, salt, ...(s ? { shred: 1 as const } : {}) });
}

// ---- wallet signature ----
const short4 = (a: string | undefined) => a ? `${a.slice(0, 6)}…${a.slice(-4)}` : 'another account';
export function hasWallet() { return !!browserEth(); }
export async function walletSign(message: string, want?: string): Promise<{ address: string; sig: string }> {
  const eth = browserEth();
  // NIGHT-2l: name the account that locked the history and what to do, instead of "No browser wallet found." and
  // "Please switch to the wallet 0x…".
  const sh = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
  if (!eth) throw new Error(want ? `No wallet found in this browser. Your history was locked by the wallet ${sh(want)}: turn on the wallet extension that holds it, then tap Unlock.` : 'No wallet found in this browser.');
  return walletPersonalSign(eth, message, want ? { want, wrong: (have) => `This history was locked by the wallet ${sh(want)}, but your wallet now uses ${sh(have)}. Switch to ${sh(want)} in the wallet, then tap Unlock.` } : {}); // FIX-wallet4100: one more permission prompt on 4100, plain errors
}
/** NIGHT-44b: the ordinary account that made a 65-byte signature of `message`, lower case; undefined for other
 *  signatures or when it cannot be read. Used only to explain a key that does not fit (never to refuse a setup: a
 *  smart account may sign with its owner's key and still give a stable signature). viem loads only on this path. */
async function signerOf(message: string, sig: string): Promise<string | undefined> {
  if (!/^0x[0-9a-fA-F]{130}$/.test(sig)) return undefined;
  try { const { recoverMessageAddress } = await import('viem'); return (await recoverMessageAddress({ message, signature: sig as `0x${string}` })).toLowerCase(); } catch { return undefined; }
}
export async function setupWallet(): Promise<void> {
  const a = await walletSign(WALLET_MESSAGE);
  // X6: a smart account (Coinbase Wallet, Base Account) signs with a passkey or a wrapper: longer than 65 bytes and
  // different every time. Say so after the first prompt instead of asking for a second one that cannot help.
  if (a.sig.length !== 132) throw new Error('This wallet is a smart account. Its signatures change every time, so they cannot lock your history. Use a passkey or a device key here; you can still pay with this wallet in Account.');
  const b = await walletSign(WALLET_MESSAGE);
  if (b.address.toLowerCase() !== a.address.toLowerCase()) throw new Error('The wallet switched accounts between the two signatures. Pick one account in the wallet, then try again.');
  if (a.sig !== b.sig) throw new Error('Your wallet produces random signatures, so it cannot derive a stable key. Use a passkey or device key.');
  const salt = randomBytes(16);
  const s = await freshShred();
  await finishSetup(await aesFrom(join(enc.encode(a.sig), s), salt), { method: 'wallet', address: a.address.toLowerCase(), salt: b64url(salt), msgV: 2, ...(s ? { shred: 1 as const } : {}) });
}

// ---- device key ----
export async function setupDevice(): Promise<void> {
  const s = await freshShred();
  const stored = s ? await newDeviceBase() : await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const k = s ? await deviceAes(stored, s) : stored;
  creating = true;
  try {
    await tx(META, 'readwrite', (st) => st.put(stored, 'deviceKey'));
    await finishSetup(k, { method: 'device', salt: '', ...(s ? { shred: 1 as const } : {}) });
  } finally { creating = false; } // review 110: never left on after a failed setup
}

export async function unlock(): Promise<void> {
  const m = await getMeta();
  if (!m) throw new Error('no vault');
  if (m.method === 'device') {
    const stored = await tx<CryptoKey>(META, 'readonly', (st) => st.get('deviceKey'));
    const s = await shredOf(m);
    await checkKey(s ? await deviceAes(stored, s) : stored, m);
    return addShred(m);
  }
  let ikm: Uint8Array;
  if (m.method === 'passkey') ikm = (await prfGet(b64urlDecode(m.credId!))).out;
  else {
    const msg = m.msgV === 2 ? WALLET_MESSAGE : WALLET_MESSAGE_V1;
    const { sig, address } = await walletSign(msg, m.address);
    if (address.toLowerCase() !== m.address) throw new Error(`This history was locked by the wallet ${short4(m.address)}, but your wallet now uses ${address.slice(0, 6)}…${address.slice(-4)}. Switch accounts in the wallet, then tap Unlock.`);
    ikm = enc.encode(sig);
    // NIGHT-2h: the key comes from the signature's exact text, and wallet apps write the same signature differently
    // (v as 00/01 or 1b/1c, upper-case hex, the other valid s). Same seed, other app or a wallet update: try those
    // forms of this one signature before saying the key does not fit. No extra prompt; nothing else is accepted.
    const salt = b64urlDecode(m.salt), sh = await shredOf(m);
    let fit = false;
    for (const f of sigForms(sig)) {
      const b = enc.encode(f);
      if (await fits(await aesFrom(join(b, sh), salt), m)) { ikm = b; fit = true; break; }
    }
    // NIGHT-44b: a wallet that shows the right account but signs with another one: say that, not only "does not fit".
    const by = fit ? undefined : await signerOf(msg, sig);
    if (by && by !== m.address) throw new Error(`The wallet signed with ${short4(by)}, not with ${short4(m.address)}, the wallet that locked this history. Switch to ${short4(m.address)} in the wallet, then tap Unlock.`);
  }
  await checkKey(await aesFrom(join(ikm, await shredOf(m)), b64urlDecode(m.salt)), m);
  return addShred(m, ikm);
}
/** SA-wipedisk: a vault made before the shred existed moves to a shredded key once, at unlock, in the same atomic
 *  re-seal as a move to a passkey. Under the shred lock, and only if the stored lock is still the one just opened (so
 *  two tabs never both write a shred: the second sees the first one's lock and stops). Any failure keeps the vault as
 *  it was. Records written before stay in the old form in the browser's database files until it compacts them. */
async function addShred(m: VaultMeta, ikm?: Uint8Array): Promise<void> {
  if (m.shred || !(await shred.shredSupported())) return;
  try {
    await shred.shredLock(async () => {
      const now = await tx<VaultMeta | undefined>(META, 'readonly', (st) => st.get('vault'));
      if (!now || now.shred || now.check !== m.check || !key) return;
      const s = await shred.writeShred();
      if (!s) return;
      const { check: _c, createdAt: _a, ...rest } = m;
      try {
        if (m.method === 'device') { const base = await newDeviceBase(); await rekeyTo(await deviceAes(base, s), { ...rest, shred: 1 }, () => {}, base); }
        else await rekeyTo(await aesFrom(join(ikm!, s), b64urlDecode(m.salt)), { ...rest, shred: 1 });
      } catch (e) { await shred.dropShred(); throw e; } // no stored lock uses it (still under the lock): no file left behind
    });
  } catch { /* stays as it was; tried again at the next unlock */ }
}

// Review 97g: bumped by destroy and wipe; a write that started before is dropped instead of re-creating the database
// (with one record under the erased key) after a panic wipe.
let gen = 0;
export const DELETE_WAIT_MS = 5000;
/** SA-ttldisk: records that are sealed a second time with a key of their own (recordKeys.ts): each chat, and the chat
 *  list (its titles). Deleting one removes its key first, so the copy the database files keep cannot be opened. */
export const keyedRecord = (k: string) => k.startsWith('chat:') || k === 'chats';
/** SA-ttldisk, shipped in two steps so the build kept for rollback always reads what the live one writes: the first
 *  release reads records with their own key and deletes their keys, the next one also writes them. */
const KEYED_WRITES = true;
const INNER = 'rk1.';
const innerAad = (name: string) => enc.encode('r0-record/' + name);
async function innerKey(raw: Uint8Array, use: KeyUsage): Promise<CryptoKey> { return crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, [use]); }
async function sealInner(e: { id: string; key: Uint8Array }, name: string, json: string): Promise<string> {
  const iv = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource, additionalData: innerAad(name) as BufferSource }, await innerKey(e.key, 'encrypt'), enc.encode(json) as BufferSource));
  return INNER + e.id + '.' + b64url(iv) + '.' + b64url(ct);
}
/** The JSON text of a record; undefined for one sealed with a key that was removed (the record was deleted). */
async function openInner(text: string, name: string): Promise<string | undefined> {
  if (!text.startsWith(INNER)) return text; // JSON never starts with this: a record from before, vault key only
  const [id, iv, ct] = text.slice(INNER.length).split('.');
  const raw = await recordKeys.keyFor(name, id);
  if (!raw) return undefined;
  return dec.decode(new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64urlDecode(iv) as BufferSource, additionalData: innerAad(name) as BufferSource }, await innerKey(raw, 'decrypt'), b64urlDecode(ct) as BufferSource)));
}
export interface PutOptions { /** SA-ttldisk: seal with a new record key and remove the older one (something left the record) */ fresh?: boolean }
export async function put(k: string, v: unknown, o: PutOptions = {}): Promise<void> {
  await writeSlot(async () => {
    if (!key) throw new Error('vault locked');
    const json = JSON.stringify(v);
    const store = async (text: string): Promise<boolean> => {
      const g = gen;
      if (!key) return false;
      const s = await seal(key, enc.encode(text), k);
      if (g !== gen || !key) return false; // the vault was wiped or locked meanwhile: drop the write
      await tx(STORE, 'readwrite', (st) => st.put(s, k));
      return true;
    };
    if (KEYED_WRITES && keyedRecord(k) && (await recordKeys.available())) {
      try { await recordKeys.withKey(k, !!o.fresh, async (e) => store(await sealInner(e, k, json))); return; }
      catch (e) { if (!(e instanceof recordKeys.DamagedKeys)) throw e; }
    }
    await store(json);
  });
}
export async function get<T>(k: string): Promise<T | undefined> {
  if (!key) throw new Error('vault locked');
  const s = await tx<string | undefined>(STORE, 'readonly', (st) => st.get(k));
  if (!s) return undefined;
  const text = await openInner(dec.decode(await open(key, s, k)), k);
  return text === undefined ? undefined : JSON.parse(text);
}
/** Read, change and write one key with no other update of that key in between (this tab and, with Web Locks,
 *  other tabs). `change` returns the new value, or undefined to keep the stored one. Resolves to the stored value.
 *  `change` is synchronous on purpose: calling update for the same key from inside it would wait forever.
 *  `fresh(old, next)`: true when something left the record (SA-ttldisk: it then gets a new record key). */
export function update<T>(k: string, change: (old: T | undefined) => T | undefined, fresh?: (old: T | undefined, next: T) => boolean): Promise<T | undefined> {
  return oneAtATime(`vault:${k}`, async () => {
    const old = await get<T>(k);
    const next = change(old);
    if (next === undefined) return old;
    await put(k, next, { fresh: !!fresh?.(old, next) });
    return next;
  });
}
/** U-midanswer: in the same per-key queue as update, so an update that read the record before the delete cannot write it
 *  back after. SA-ttldisk: a keyed record loses its key first. */
export function del(k: string): Promise<void> {
  return oneAtATime(`vault:${k}`, () => writeSlot(async () => {
    const remove = async () => { await tx(STORE, 'readwrite', (st) => st.delete(k)); };
    if (keyedRecord(k) && (await recordKeys.available())) {
      try { await recordKeys.dropKey(k, remove); return; }
      catch (e) { if (!(e instanceof recordKeys.DamagedKeys)) throw e; }
    }
    await remove();
  }));
}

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
  const s = await shredOf(meta); // the same shred: it belongs to this browser, not to the lock
  const next = await newPasskeyKey(s);
  await rekeyTo(next.k, { method: 'passkey', credId: next.credId, salt: next.salt, ...(s ? { shred: 1 as const } : {}) }, onStatus);
}

/** Re-seals every record under `k2` and switches the lock to `m2` atomically (exported for tests). */
export async function rekeyTo(k2: CryptoKey, m2: Omit<VaultMeta, 'check' | 'createdAt'>, onStatus: (s: string) => void = () => {}, deviceBase?: CryptoKey): Promise<void> {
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
      if (await commitRekey(before, after, m, deviceBase)) { gen++; key = k2; meta = m; return; }
    }
    throw new Error('Your history changed while it was being moved (another r0 tab?). Close other r0 tabs and try again. Nothing was changed.');
  } finally { rekeying = undefined; done(); }
}

function commitRekey(before: Map<string, unknown>, after: Map<string, string>, m: VaultMeta, deviceBase?: CryptoKey): Promise<boolean> {
  return db().then((d) => new Promise<boolean>((res, rej) => {
    const v = d.version;
    d.close(); dbp = undefined;
    let same = true;
    const r = indexedDB.open(DB, v + 1);
    r.onupgradeneeded = () => {
      const t = r.transaction!;
      const st = t.objectStore(STORE), mt = t.objectStore(META);
      const abort = () => { if (same) { same = false; t.abort(); } };
      const write = () => { for (const [n, x] of after) st.put(x, n); mt.put(m, 'vault'); if (deviceBase) mt.put(deviceBase, 'deviceKey'); else mt.delete('deviceKey'); };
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
  await shred.dropShred(); // SA-wipedisk: first, so what the database files keep after the clear cannot be opened
  await recordKeys.dropAll().catch(() => false); // SA-ttldisk
  await tx(STORE, 'readwrite', (st) => st.clear());
  await tx(META, 'readwrite', (st) => st.clear());
  key = undefined; meta = undefined;
}

/** Panic: closes and deletes the whole vault database (not just its records), then forgets the key. */
export async function destroy(): Promise<{ blocked?: boolean; shredLeft?: boolean }> {
  gen++; key = undefined;
  // SA-wipedisk: before anything else; a browser whose file storage does not answer cannot hold up the wipe
  const gone = await Promise.race([shred.dropShred(), new Promise<boolean>((r) => setTimeout(() => r(false), 2000))]);
  void recordKeys.dropAll().catch(() => false); // SA-ttldisk (the shred above already makes every record unreadable)
  try { await wipe(); } catch { /* deleting below covers it */ }
  destroyed = true;
  try { (await dbp)?.close(); } catch { /* not open */ }
  dbp = undefined; key = undefined; meta = undefined;
  // Review 105a: wait for the deletion itself. "blocked" means another tab still has the database open; open tabs close
  // it when asked (onversionchange above), so the deletion goes on once they do. Give up waiting after a few seconds.
  // Review 106: say so when the deletion was still waiting on another tab (its records were already cleared above).
  return new Promise((res) => {
    const r = indexedDB.deleteDatabase(DB);
    const left = gone ? {} : { shredLeft: true };
    const t = setTimeout(() => res({ blocked: true, ...left }), DELETE_WAIT_MS);
    r.onsuccess = r.onerror = () => { clearTimeout(t); res(left); };
  });
}
