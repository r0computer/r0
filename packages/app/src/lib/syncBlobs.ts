// U-bigsync: long texts and pictures of a synced chat travel as records of their own ("blob:<chat id>:<hash>"), sealed
// like every other record. The chat's record then names them by hash. So a chat with pictures fits into sync at all,
// and a new message in it does not upload every picture again. Pure functions, no storage, no network.
import { contentHash } from '../../../attest/src/sync.ts';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, enc } from '../../../attest/src/bytes.ts';

/** Strings from this length on leave the chat's record. */
export const MIN_BLOB = 16_000;
/** Characters per blob: at three bytes a character (Chinese, Japanese) its sealed record stays under MAX_RECORD. */
export const BLOB_CHARS = 250_000;
const HASH = /^[0-9a-f]{32}$/;

/** What stands in the chat's record. `h`: hash of the whole chat data, checked after it is put together again.
 *  No `chat` field on purpose: an older app version refuses the record instead of showing a chat without its files. */
export interface Packed { v: 2; h: string; lean?: unknown; /** the chat itself is long: its JSON, in blobs */ parts?: string[] }
export const isPacked = (d: any): d is Packed => !!d && typeof d === 'object' && d.v === 2 && typeof d.h === 'string';
export const hashOf = (data: unknown) => contentHash({ name: '', updatedAt: '', data });
export const blobPrefix = (chatName: string) => `blob:${chatName.slice('chat:'.length)}:`;

function cut(s: string, blobs: Map<string, string>): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length;) {
    let end = Math.min(s.length, i + BLOB_CHARS);
    if (end < s.length && /[\ud800-\udbff]/.test(s[end - 1])) end--; // never between the two halves of a character
    const piece = s.slice(i, end), h = bytesToHex(sha256(enc.encode(piece))).slice(0, 32);
    blobs.set(h, piece); out.push(h); i = end;
  }
  return out;
}

/** The record for a chat, and the pieces that go beside it. A chat without long strings stays as it is. */
export function pack(data: unknown): { data: unknown; blobs: Map<string, string> } {
  const blobs = new Map<string, string>();
  const plain = JSON.parse(JSON.stringify(data)); // what the other device will read: no undefined fields
  const walk = (x: any): any => {
    if (typeof x === 'string') return x.length >= MIN_BLOB ? { $blob: cut(x, blobs) } : x;
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v)]));
    return x;
  };
  const lean = walk(plain), json = JSON.stringify(lean);
  if (json.length > BLOB_CHARS) return { data: { v: 2, h: hashOf(plain), parts: cut(json, blobs) } satisfies Packed, blobs };
  if (!blobs.size) return { data, blobs };
  return { data: { v: 2, h: hashOf(plain), lean } satisfies Packed, blobs };
}

const refOf = (x: any): string[] | undefined => {
  const k = x && typeof x === 'object' && !Array.isArray(x) ? Object.keys(x) : [];
  return k.length === 1 && k[0] === '$blob' && Array.isArray(x.$blob) && x.$blob.every((h: unknown) => typeof h === 'string' && HASH.test(h)) ? x.$blob : undefined;
};
function refs(x: any, out = new Set<string>()): Set<string> {
  const r = refOf(x);
  if (r) r.forEach((h) => out.add(h));
  else if (x && typeof x === 'object') for (const v of Object.values(x)) refs(v, out);
  return out;
}

/** Puts a chat together again. `get` returns the pieces it can find for the hashes asked. Undefined when a piece is
 *  missing or the result is not what the sending device hashed. */
export async function unpack(p: Packed, get: (hashes: string[]) => Promise<Map<string, string>>): Promise<unknown | undefined> {
  const join = (hs: string[], m: Map<string, string>) => (hs.every((h) => m.has(h)) ? hs.map((h) => m.get(h)!).join('') : undefined);
  try {
    let lean = p.lean;
    if (p.parts) {
      if (!Array.isArray(p.parts) || !p.parts.every((h) => typeof h === 'string' && HASH.test(h))) return undefined;
      const s = join(p.parts, await get([...new Set(p.parts)]));
      if (s === undefined) return undefined;
      lean = JSON.parse(s);
    }
    const need = [...refs(lean)], m = need.length ? await get(need) : new Map<string, string>();
    if (!need.every((h) => m.has(h))) return undefined;
    const walk = (x: any): any => {
      const r = refOf(x);
      if (r) return join(r, m);
      if (Array.isArray(x)) return x.map(walk);
      if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v)]));
      return x;
    };
    const data = walk(lean);
    return hashOf(data) === p.h ? data : undefined;
  } catch { return undefined; }
}
