// W5: address book and wallet notes. Lives only in the encrypted vault on this device and travels with encrypted sync
// (the server sees ciphertext only). Labels help the user recognise addresses in wallet insight and the transaction
// explainer; a label is the user's own text and goes to the model only inside the encrypted message, as "your label".
// Notes never leave the vault except through encrypted sync and backups.
import * as vault from './vault.ts';
import * as tombs from './tombstones.ts';
import { bytesToHex, randomBytes } from '../../../attest/src/bytes.ts';
import { cleanName } from './organize.ts';

export interface Entry { id: string; address: string; label: string; note?: string; updatedAt: string }
export const MAX_ENTRIES = 500;
export const MAX_LABEL = 60;
export const MAX_NOTE = 1000;
const KEY = 'addressbook';
const ADDR = /^0x[0-9a-fA-F]{40}$/;

export function valid(x: unknown): x is Entry {
  const e = x as Entry;
  return !!e && typeof e.id === 'string' && e.id.length <= 40 && typeof e.address === 'string' && ADDR.test(e.address)
    && typeof e.label === 'string' && e.label.length >= 1 && e.label.length <= MAX_LABEL
    && (e.note === undefined || (typeof e.note === 'string' && e.note.length <= MAX_NOTE)) && typeof e.updatedAt === 'string';
}

export async function list(): Promise<Entry[]> {
  return ((await vault.get<Entry[]>(KEY)) ?? []).filter(valid).sort((a, b) => a.label.localeCompare(b.label));
}
export async function putList(items: Entry[]): Promise<void> { await vault.update<Entry[]>(KEY, () => items); }
/** U-restorerace: adds entries from a restore without touching the list as it is now (an entry added, changed or removed
 *  in another tab while the restore ran stays so). An address or id already here is skipped. */
export async function addEntries(add: Entry[]): Promise<void> {
  if (!add.length) return;
  await vault.update<Entry[]>(KEY, (old) => {
    const cur = old ?? [], have = new Set(cur.map((e) => e.address.toLowerCase())), ids = new Set(cur.map((e) => e.id));
    const n = add.filter((e) => !have.has(e.address.toLowerCase()) && !ids.has(e.id) && (have.add(e.address.toLowerCase()), true));
    return n.length ? [...cur, ...n].slice(0, MAX_ENTRIES) : undefined;
  });
}
export async function removedIds(): Promise<string[]> { return (await vault.get<string[]>(KEY + '-removed')) ?? []; }

/** Labels by lower-case address, for reports and panels. */
export async function labels(): Promise<Record<string, string>> {
  return Object.fromEntries((await list()).map((e) => [e.address.toLowerCase(), e.label]));
}

/** Address poisoning: a scammer makes an address with the same first and last characters as one you use, sends you
 *  nothing or a cent from it, and waits for you to copy it from your history. Returns the saved address that `address`
 *  imitates: at least the first 4 and the last 4 hex digits are the same, but it is another address. (By chance that
 *  happens once in about 4 billion.) */
export function imitates(address: string, saved: { address: string; label: string }[]): { address: string; label: string } | undefined {
  const a = address.toLowerCase();
  if (!ADDR.test(a) || saved.some((e) => e.address.toLowerCase() === a)) return undefined;
  return saved.find((e) => { const b = e.address.toLowerCase(); return b.slice(0, 6) === a.slice(0, 6) && b.slice(-4) === a.slice(-4); });
}
export const imitationText = (address: string, e: { address: string; label: string }) => `${address} looks like your saved address "${e.label}" but is a different one (yours is ${e.address}). Scammers make look-alike addresses so that you copy the wrong one. Compare every character.`;

/** The user's own addresses: the book and the r0 wallet. */
export async function known(): Promise<{ address: string; label: string }[]> {
  const { getWallet } = await import('./wallet.ts');
  const [items, w] = await Promise.all([list().catch(() => []), getWallet().catch(() => undefined)]);
  return [...items.map((e) => ({ address: e.address, label: e.label })), ...(w ? [{ address: w.address, label: 'my r0 wallet' }] : [])];
}

/** Create (no id) or update. The address is checked (EIP-55 when mixed case) and stored checksummed; one entry per
 *  address (saving an address that is already there updates it). Throws a plain sentence. */
export async function save(p: { id?: string; address: string; label: string; note?: string }): Promise<Entry> {
  const { parseAddress } = await import('./walletInsight.ts');
  const address = await parseAddress(p.address);
  const label = cleanName(p.label).slice(0, MAX_LABEL);
  if (!label) throw new Error('Give the address a label.');
  const note = (p.note ?? '').trim();
  if (note.length > MAX_NOTE) throw new Error(`Keep the note under ${MAX_NOTE} characters (now ${note.length}).`);
  let e!: Entry, dropped: string[] = [];
  // U-listrace: read and written in one step, so a sync round at the same moment cannot drop it
  await vault.update<Entry[]>(KEY, (old) => {
    const items = old ?? [];
    const same = (p.id ? items.find((x) => x.id === p.id) : undefined) ?? items.find((x) => x.address.toLowerCase() === address.toLowerCase());
    if (!same && items.length >= MAX_ENTRIES) throw new Error(`You can keep up to ${MAX_ENTRIES} addresses.`);
    // NIGHT-2u: address poisoning at the moment of saving. A look-alike copied from the wallet's history and saved (or
    // pasted over a saved entry) would make every later send "from the book" go to the scammer, past the look-alike
    // check that protects typed addresses. By chance such a match happens once in about 4 billion, so it is refused.
    const like = imitates(address, items);
    if (like) throw new Error(`Not saved: ${imitationText(address, like)} If the recipient really gave you this new address, remove "${like.label}" first, then save this one.`);
    const twin = items.find((x) => x.id !== same?.id && x.label.toLowerCase() === label.toLowerCase());
    if (twin) throw new Error(`Not saved: "${twin.label}" is already the label of ${twin.address}. Two entries with one label could be mixed up when you pick one to send to; give this one another label.`);
    e = { id: same?.id ?? 'a-' + bytesToHex(randomBytes(6)), address, label, ...(note ? { note } : {}), updatedAt: new Date().toISOString() };
    // Editing an entry to an address another entry already has: keep one.
    const rest = items.filter((x) => x.id !== e.id && x.address.toLowerCase() !== address.toLowerCase());
    dropped = items.filter((x) => x.id !== e.id && x.address.toLowerCase() === address.toLowerCase()).map((x) => x.id);
    return [...rest, e];
  });
  if (dropped.length) await markRemoved(dropped);
  return e;
}

export async function remove(id: string): Promise<void> {
  await vault.update<Entry[]>(KEY, (old) => (old ?? []).filter((x) => x.id !== id));
  await markRemoved([id]);
}
const markRemoved = (ids: string[]) => tombs.markRemoved(KEY, ids);
