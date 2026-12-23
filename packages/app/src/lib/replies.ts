// U-share-proof-b: the enclave's encrypted reply behind a NEAR answer, kept so a shared answer can prove the enclave
// sent its words (attest/src/share.ts checkReply). One record per answer, keyed by its receipt hash: the reply bytes
// exactly as this device hashed them (compressed) and the one key that opens them, which does not open the question.
// The bytes are useless without that key, and the key opens only this answer (its reasoning included). Kept for
// KEEP_DAYS and within a size budget, in the encrypted vault only; never synced, not in backups, none for incognito
// chats, gone with the chat that holds the answer.
import * as vault from './vault.ts';
import { b64url, b64urlDecode, bytesToHex } from '../../../attest/src/bytes.ts';
import { sha256 } from '@noble/hashes/sha2.js';
import type { AnswerKey } from '../../../attest/src/e2ee.ts';

const INDEX = 'reply-index';
export const KEEP_DAYS = 7;
export const MAX_REPLIES = 300;
/** Compressed bytes kept in all (about 200 bytes per token: some 150,000 tokens of answers). */
export const MAX_TOTAL = 30_000_000;
/** Longest single reply kept (compressed); a share file holds at most 2 MB in all. */
export const MAX_ONE = 1_400_000;

export interface KeptReply { key: AnswerKey; z: string; responseHash: string }
type IndexItem = { h: string; at: number; n: number };

async function deflate(b: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
}

const okHash = (h: string) => /^0x[0-9a-f]{64}$/.test(h);

/** Keeps one answer's reply. `stream` must hash to the receipt's responseHash (checked again when shared). */
export async function saveReply(receiptHash: string, responseHash: string, stream: Uint8Array, key: AnswerKey, now = Date.now()): Promise<boolean> {
  if (!vault.isUnlocked() || !okHash(receiptHash) || bytesToHex(sha256(stream)) !== responseHash) return false;
  const z = b64url(await deflate(stream));
  if (z.length > MAX_ONE) return false;
  await vault.put('reply:' + receiptHash, { key, z, responseHash } satisfies KeptReply);
  const index = ((await vault.get<IndexItem[]>(INDEX)) ?? []).filter((x) => x.h !== receiptHash);
  index.push({ h: receiptHash, at: now, n: z.length });
  await vault.put(INDEX, await prune(index, now));
  return true;
}

/** Oldest first out: past KEEP_DAYS, beyond MAX_REPLIES, or beyond MAX_TOTAL bytes. */
async function prune(index: IndexItem[], now: number): Promise<IndexItem[]> {
  index.sort((a, b) => a.at - b.at);
  let total = index.reduce((a, x) => a + x.n, 0);
  const keep: IndexItem[] = [];
  for (const [i, x] of index.entries()) {
    const left = index.length - i;
    if (now - x.at > KEEP_DAYS * 86_400_000 || left > MAX_REPLIES || total > MAX_TOTAL) { total -= x.n; await vault.del('reply:' + x.h); }
    else keep.push(x);
  }
  return keep;
}

export async function loadReply(receiptHash: string, now = Date.now()): Promise<{ stream: Uint8Array; key: AnswerKey } | undefined> {
  if (!vault.isUnlocked() || !okHash(receiptHash)) return undefined;
  const index = (await vault.get<IndexItem[]>(INDEX)) ?? [];
  const it = index.find((x) => x.h === receiptHash);
  if (!it || now - it.at > KEEP_DAYS * 86_400_000) return undefined;
  const r = await vault.get<KeptReply>('reply:' + receiptHash);
  if (!r) return undefined;
  const stream = new Uint8Array(await new Response(new Blob([b64urlDecode(r.z) as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
  return bytesToHex(sha256(stream)) === r.responseHash ? { stream, key: r.key } : undefined;
}

/** Whether a reply is kept for this answer (for the share sheet). */
export async function hasReply(receiptHash: string, now = Date.now()): Promise<boolean> {
  if (!vault.isUnlocked() || !okHash(receiptHash)) return false;
  const it = ((await vault.get<IndexItem[]>(INDEX)) ?? []).find((x) => x.h === receiptHash);
  return !!it && now - it.at <= KEEP_DAYS * 86_400_000;
}

/** Deletes the replies of these answers (all when 'all'). */
export async function forgetReplies(hashes: Iterable<string> | 'all'): Promise<void> {
  if (!vault.isUnlocked()) return;
  const index = (await vault.get<IndexItem[]>(INDEX)) ?? [];
  const want = hashes === 'all' ? undefined : new Set(hashes);
  const gone = index.filter((x) => !want || want.has(x.h));
  if (hashes === 'all') for (const k of await vault.keys()) if (k.startsWith('reply:')) await vault.del(k);
  if (!gone.length) return;
  await vault.put(INDEX, index.filter((x) => !gone.includes(x)));
  for (const x of gone) await vault.del('reply:' + x.h);
}
