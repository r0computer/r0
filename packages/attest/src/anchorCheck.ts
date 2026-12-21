// X2: is this receipt on the chain? Worked out on the device: the leaf is computed from the receipt's own fields, the
// Merkle path comes from the receipt file or from r0's public list, and the root is read from the one contract named
// here. The list holds every anchored leaf and is the same for everyone, so asking for it says nothing. The node (in the
// app: r0's relay, which does not know who asks) sees which batch is read; a batch of one is a single receipt.
import { contentHash, hashPair, leafOf, receiptHash, reasoningHash, verifyProof, type Receipt, type ReceiptProof } from './receipt.ts';
import { hexToBytes } from './bytes.ts';

export const BASE_SEPOLIA = 84532;
export const ANCHOR_CONTRACT = '0x0f1a3f0e73a25529cb7dc5c2f5b3e7ba96702023';
export const ANCHORED_AT = '0x9591a610';                                                        // anchoredAt(bytes32)
export const ROOT_ANCHORED = '0xe3a84efc575d00cb7416d7846cd945a021d9ea50abadeebe3ca430471eaf5694'; // event RootAnchored
export const EVERY_MIN = 60;

export interface AnchorList {
  v: 1; chainId: number; contract: string;
  /** every receipt r0 signed up to this time (unix ms) is in a batch below */ upTo: number;
  /** next round (unix ms) */ nextAt: number;
  batches: { leaves: string[]; tx: string; /** where to look; both are checked on the chain */ block?: number; batch?: number }[];
}
export type AnchorOutcome =
  | { state: 'anchored'; proof: ReceiptProof; time: number; batch?: number; block?: number; /** the file holds reasoning the receipt does not cover */ uncovered?: true }
  | { state: 'pending'; minutes: number }
  | { state: 'mismatch'; why: string }
  | { state: 'before'; why: string }
  | { state: 'unknown'; why: string };
export interface AnchorSource { /** JSON-RPC read on Base Sepolia */ rpc: (method: string, params: unknown[]) => Promise<unknown>; list: () => Promise<unknown>; now?: () => number }

const HEX32 = /^0x[0-9a-f]{64}$/;
const MAX_PATH = 40;

/** Merkle tree over a batch as r0 builds it: sorted leaves, neighbours paired, an odd one moves up. */
export function buildTree(leaves: string[]): { root: string; proofs: Map<string, string[]> } {
  const sorted = [...new Set(leaves.map((l) => l.toLowerCase()))].sort();
  const proofs = new Map<string, string[]>(sorted.map((l) => [l, []]));
  let level = sorted.map((l) => ({ h: l, members: [l] }));
  if (level.length === 0) return { root: '0x' + '00'.repeat(32), proofs };
  while (level.length > 1) {
    const next: typeof level = [];
    for (let i = 0; i < level.length; i += 2) {
      if (i + 1 === level.length) { next.push(level[i]); continue; }
      const a = level[i], b = level[i + 1];
      for (const m of a.members) proofs.get(m)!.push(b.h);
      for (const m of b.members) proofs.get(m)!.push(a.h);
      next.push({ h: hashPair(a.h, b.h), members: [...a.members, ...b.members] });
    }
    level = next;
  }
  return { root: level[0].h, proofs };
}

export function parseList(x: unknown): AnchorList | undefined {
  const l = x as AnchorList;
  if (!l || typeof l !== 'object' || l.v !== 1 || !Number.isFinite(l.upTo) || !Number.isFinite(l.nextAt) || !Array.isArray(l.batches)) return undefined;
  return l.batches.every((b) => b && Array.isArray(b.leaves) && b.leaves.every((h) => typeof h === 'string' && HEX32.test(h)) && typeof b.tx === 'string' && HEX32.test(b.tx)) ? l : undefined;
}

/** The proof saved in a receipt file, if there is one and it has the expected shape ('bad' when it has not). */
function savedProof(r: Receipt): ReceiptProof | 'bad' | undefined {
  const a = r.anchor;
  if (a === undefined || a === null) return undefined;
  const ok = typeof a === 'object' && a.v === 1 && a.chainId === BASE_SEPOLIA && typeof a.root === 'string' && HEX32.test(a.root)
    && Array.isArray(a.proof) && a.proof.length <= MAX_PATH && a.proof.every((p) => typeof p === 'string' && HEX32.test(p));
  return ok ? a : 'bad';
}

const num = (x: unknown): number => { if (typeof x !== 'string' || !/^0x[0-9a-fA-F]{1,64}$/.test(x)) throw new Error('unexpected answer from the node'); return Number(BigInt(x)); };

export async function checkAnchor(r: Receipt, s: AnchorSource): Promise<AnchorOutcome> {
  const now = (s.now ?? Date.now)();
  if (!r || typeof r !== 'object' || !r.core || typeof r.core !== 'object' || (r.core as { kind?: unknown }).kind !== 'r0-answer-receipt') throw new Error('this is not an r0 receipt');
  const rh = receiptHash(r.core), leaf = leafOf(rh);
  // What the file says about itself first: a changed file never matches the chain, whatever the chain holds.
  if (typeof r.receiptHash === 'string' && r.receiptHash.toLowerCase() !== rh) return { state: 'mismatch', why: 'the fields of this receipt were changed after r0 signed it' };
  // Content that cannot be checked must not look checked: without its salt, or with reasoning no hash covers.
  if (r.content && !r.salt) return { state: 'mismatch', why: 'the conversation in this file cannot be checked against the receipt: the number needed for that (salt) was removed' };
  if (r.salt && r.content) {
    let same = false, thought = true;
    try {
      same = contentHash(hexToBytes(r.salt), r.content.messages, r.content.answer) === r.core.contentHash;
      if (r.core.reasoningHash !== undefined) thought = !!r.content.reasoning && reasoningHash(hexToBytes(r.salt), r.content.reasoning) === r.core.reasoningHash;
    } catch { /* malformed: not the same */ }
    if (!same) return { state: 'mismatch', why: 'the conversation in this file is not the one the receipt was made for' };
    if (!thought) return { state: 'mismatch', why: "the model's reasoning in this file is not the one the receipt was made for" };
  }

  const saved = savedProof(r);
  let p: ReceiptProof | undefined, fromList = false;
  if (saved === 'bad') return { state: 'mismatch', why: 'the proof in this file is damaged' };
  if (saved) {
    if (!verifyProof(leaf, saved.proof, saved.root)) return { state: 'mismatch', why: 'the proof in this file does not lead from this receipt to its batch' };
    p = saved;
  } else {
    let list: AnchorList | undefined;
    try { list = parseList(await s.list()); } catch { /* below */ }
    if (!list) return (r.format ?? 1) >= 2 ? { state: 'unknown', why: "this file has no proof in it, and r0's public list of batches could not be read" }
      : { state: 'before', why: "this receipt was issued before proofs were part of the file, and r0's public list of batches could not be read" };
    const b = list.batches.find((x) => x.leaves.includes(leaf));
    if (!b) {
      const at = Date.parse(r.core.answeredAt);
      // Ten minutes of tolerance: the time in the receipt is from the device that got the answer.
      const old = list.upTo - at; // from a day on, a wrong clock no longer explains it
      if (old >= 600_000 && old < 86_400_000) return { state: 'unknown', why: "r0's list does not hold it, although receipts from that time should be there. The clock of the device that got the answer may have been wrong; if it is still missing after the next batch, r0 did not anchor it or the file was changed" };
      if (!(old >= 86_400_000)) return { state: 'pending', minutes: Math.max(1, Math.min(EVERY_MIN, Math.ceil((list.nextAt - now) / 60_000))) };
      return { state: 'mismatch', why: 'no batch contains it, although receipts from that time should be anchored' };
    }
    const { root, proofs } = buildTree(b.leaves);
    p = { v: 1, chainId: BASE_SEPOLIA, contract: ANCHOR_CONTRACT, root, proof: proofs.get(leaf)!, tx: b.tx, ...(Number.isSafeInteger(b.block) ? { block: b.block } : {}) };
    fromList = true;
  }

  // Only this contract counts, whatever the file or the list names.
  let time: number;
  try { time = num(await s.rpc('eth_call', [{ to: ANCHOR_CONTRACT, data: ANCHORED_AT + p.root.slice(2) }, 'latest'])); }
  catch (e: any) { return { state: 'unknown', why: `Base Sepolia could not be read (${String(e?.message ?? e).slice(0, 80)})` }; }
  if (!time) return { state: 'mismatch', why: fromList ? "the contract does not hold the batch r0's list names" : 'the contract does not hold the batch this file names' };

  // Batch number and block come from the event itself; without them the answer above still stands.
  let batch: number | undefined, block: number | undefined, tx: string | undefined;
  if (Number.isSafeInteger(p.block) && p.block! > 0) try {
    const at = '0x' + p.block!.toString(16);
    const logs = await s.rpc('eth_getLogs', [{ address: ANCHOR_CONTRACT, fromBlock: at, toBlock: at, topics: [ROOT_ANCHORED, null, p.root] }]) as any[];
    const l = Array.isArray(logs) ? logs.find((x) => String(x?.address).toLowerCase() === ANCHOR_CONTRACT && x.topics?.[0] === ROOT_ANCHORED && String(x.topics?.[2]).toLowerCase() === p!.root) : undefined;
    if (l) { batch = num(l.topics[1]); block = num(l.blockNumber); tx = HEX32.test(String(l.transactionHash)) ? l.transactionHash : undefined; }
  } catch { /* shown without them */ }
  const { batch: _b, block: _k, tx: _t, ...base } = p;
  const sure: ReceiptProof = { ...base, contract: ANCHOR_CONTRACT, ...(batch !== undefined ? { batch } : {}), ...(block !== undefined ? { block } : p.block !== undefined ? { block: p.block } : {}), ...(tx ?? (fromList && p.tx) ? { tx: tx ?? p.tx } : {}) }; // never a transaction only the file names
  return { state: 'anchored', proof: sure, time, batch, block, ...(r.content?.reasoning && r.core.reasoningHash === undefined ? { uncovered: true as const } : {}) };
}

const day = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
/** The result in plain words, the same in the app, on proof.r0.computer and on the command line. */
export function anchorWords(o: AnchorOutcome): { title: string; text: string } {
  switch (o.state) {
    case 'anchored': return { title: `Anchored on Base${o.batch !== undefined ? ` in batch ${o.batch}, block ${o.block!.toLocaleString('en-US')}` : ''}`, text: `The fingerprint of this receipt is part of a batch stored on Base Sepolia (a test network) on ${day(o.time)}. The receipt has not changed since then.${o.uncovered ? ' The reasoning in this file is not covered by the receipt, so it could have been changed.' : ''}` };
    case 'pending': return { title: `Not anchored yet (next batch in about ${o.minutes} min)`, text: 'r0 stores new receipts about once an hour. Check again after that.' };
    case 'mismatch': return { title: 'Does not match the chain', text: `${o.why[0].toUpperCase()}${o.why.slice(1)}.` };
    case 'before': return { title: 'Issued before proofs', text: `${o.why[0].toUpperCase()}${o.why.slice(1)}. Try again later.` };
    case 'unknown': return { title: 'Could not be checked', text: `${o.why[0].toUpperCase()}${o.why.slice(1)}. This says nothing about the receipt. Try again.` };
  }
}

/** A plain JSON-RPC read, for computers that talk to a node themselves (command line). */
export const directRpc = (url: string, f: typeof fetch = fetch) => async (method: string, params: unknown[]): Promise<unknown> => {
  const res = await f(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j: any = await res.json();
  if (j?.result === undefined || j.result === null) throw new Error(String(j?.error?.message ?? `status ${res.status}`));
  return j.result;
};
