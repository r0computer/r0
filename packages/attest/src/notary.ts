// X402-notary: a timestamp for a 32-byte hash of someone else's work. r0 never sees the work, only the hash.
// The hash goes into the same hourly Merkle batch as answer receipts, under its own leaf form, so a notary entry can
// never pass as an r0 answer receipt:
//   receipt leaf = keccak256(keccak256(receiptHash)), receiptHash = keccak256(canonical JSON of the receipt core: "{...")
//   notary leaf  = keccak256(keccak256(notaryHash)),  notaryHash  = keccak256("r0 notary v1\n" || hash)
// Equal leaves would need canonical JSON that starts with "r0 notary v1\n" (it always starts with "{") or a keccak
// collision. The contract's own leafOf/verify(notaryHash, proof) works on a notary entry as on a receipt hash.
// It proves the hash existed by the time of the batch; not who made the work, and not that it is any good.
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes, enc, concat } from './bytes.ts';
import { leafOf, verifyProof } from './receipt.ts';
import { ANCHOR_CHAINS, ANCHORED_AT, BASE_SEPOLIA, CURRENT_CHAIN, buildTree, parseList, type AnchorSource } from './anchorCheck.ts';
import { canonicalJson } from './machineCheck.ts';

export const NOTARY_TAG = 'r0 notary v1\n';
export const NOTARY_NOTE_DOMAIN = 'r0 notary note v1\n';
export const NOTARY_KIND = 'r0-notary-note';
export const NOTARY_LIMITS = 'It proves that this hash existed by the time of the batch that holds it. It does not show who made the work, what it is, or that it is any good.';
const HEX32 = /^0x[0-9a-f]{64}$/;

export function isHash32(h: unknown): h is string { return typeof h === 'string' && HEX32.test(h.toLowerCase()); }
export function notaryHash(hash: string): string {
  if (!isHash32(hash)) throw new Error('a notary hash is 32 bytes: 0x and 64 hex characters');
  return '0x' + bytesToHex(keccak_256(concat(enc.encode(NOTARY_TAG), hexToBytes(hash.toLowerCase()))));
}
export function notaryLeaf(hash: string): string { return leafOf(notaryHash(hash)); }

export interface NotaryNote {
  v: 1; kind: typeof NOTARY_KIND;
  hash: string; notaryHash: string; leaf: string;
  /** when r0's server received the hash (r0's clock; the batch on Base is the proof that does not need r0) */
  receivedAt: string;
  /** the batch is closed and sent to Base, usually within a minute; about then */ batchDue: string;
  chainId: number; contract: string;
  proofUrl: string;
  limits: string;
}
export interface SignedNotaryNote { note: NotaryNote; signature: { alg: 'Ed25519'; key: string; sig: string; keyLog: string } }

const noteDigest = (n: NotaryNote) => sha256(enc.encode(NOTARY_NOTE_DOMAIN + canonicalJson(n)));

export function makeNotaryNote(hash: string, o: { receivedAt: Date; batchDue: Date; proofBase: string; chainId?: number; contract?: string }): NotaryNote {
  const h = hash.toLowerCase(), chainId = o.chainId ?? CURRENT_CHAIN;
  return { v: 1, kind: NOTARY_KIND, hash: h, notaryHash: notaryHash(h), leaf: notaryLeaf(h), receivedAt: o.receivedAt.toISOString(), batchDue: o.batchDue.toISOString(),
    chainId, contract: (o.contract ?? ANCHOR_CHAINS[chainId]?.contract ?? '').toLowerCase(), proofUrl: `${o.proofBase}?hash=${h}`, limits: NOTARY_LIMITS };
}
export function signNotaryNote(n: NotaryNote, secretHex: string, keyLog = 'https://app.r0.computer/api/keylog/entries'): SignedNotaryNote {
  const sk = hexToBytes(secretHex);
  return { note: n, signature: { alg: 'Ed25519', key: bytesToHex(ed25519.getPublicKey(sk)), sig: bytesToHex(ed25519.sign(noteDigest(n), sk)), keyLog } };
}
export function isNotaryNote(x: any): x is SignedNotaryNote { return !!x && x.note?.kind === NOTARY_KIND && x.note?.v === 1 && typeof x.signature?.sig === 'string'; }
/** The note is r0's word (signed at once); the batch on Base is the proof. True when the signature and fields agree. */
export function notaryNoteValid(s: SignedNotaryNote, key?: string): boolean {
  try {
    const n = s.note;
    if (!isHash32(n.hash) || n.notaryHash !== notaryHash(n.hash) || n.leaf !== notaryLeaf(n.hash)) return false;
    if (key && key.toLowerCase() !== s.signature.key.toLowerCase()) return false;
    return ed25519.verify(hexToBytes(s.signature.sig), noteDigest(n), hexToBytes(s.signature.key));
  } catch { return false; }
}

export type NotaryOutcome =
  | { state: 'anchored'; time: number; chainId: number; contract: string; root: string; proof: string[]; leaf: string; tx: string; block?: number }
  | { state: 'pending'; why: string }
  | { state: 'unknown'; why: string }
  | { state: 'mismatch'; why: string };

/** Looks a hash up in r0's public batch lists (the same file for everyone) and reads the root from r0's contract on
 *  the chain. The chain's time is the proof; r0's word is not needed for it. */
export async function checkNotary(hash: string, s: AnchorSource): Promise<NotaryOutcome> { return checkLeaf(notaryLeaf(hash), s); }
/** Any leaf of r0's batches (a notary entry, a Shielded record): found in the public list, its proof, and the root on the chain. */
export async function checkLeaf(leaf: string, s: AnchorSource): Promise<NotaryOutcome> {
  const read = async (id: number) => { try { const l = parseList(await s.list(id)); return l && l.chainId === id ? l : undefined; } catch { return undefined; } };
  const lists = (await Promise.all([read(CURRENT_CHAIN), read(BASE_SEPOLIA)])).filter((l) => !!l);
  if (!lists.length) return { state: 'unknown', why: "r0's public list of batches could not be read" };
  for (const l of lists) {
    const b = l.batches.find((x) => x.leaves.includes(leaf));
    if (!b) continue;
    const { root, proofs } = buildTree(b.leaves);
    const proof = proofs.get(leaf)!;
    if (!verifyProof(leaf, proof, root)) return { state: 'mismatch', why: 'the batch does not lead to its root' };
    const contract = ANCHOR_CHAINS[l.chainId].contract;
    let time: number;
    try {
      const x = await s.rpc('eth_call', [{ to: contract, data: ANCHORED_AT + root.slice(2) }, 'latest'], l.chainId);
      if (typeof x !== 'string' || !/^0x[0-9a-fA-F]{1,64}$/.test(x)) throw new Error('unexpected answer from the node');
      time = Number(BigInt(x));
    } catch (e: any) { return { state: 'unknown', why: `${ANCHOR_CHAINS[l.chainId].name} could not be read (${String(e?.message ?? e).slice(0, 80)})` }; }
    if (!time) return { state: 'mismatch', why: "the contract does not hold the batch r0's list names" };
    return { state: 'anchored', time, chainId: l.chainId, contract, root, proof, leaf, tx: b.tx, ...(Number.isSafeInteger(b.block) ? { block: b.block } : {}) };
  }
  return { state: 'pending', why: 'not in a batch on the chain yet; batches usually go out within a minute' };
}
