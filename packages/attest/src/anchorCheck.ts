// X2: is this receipt on the chain? Worked out on the device: the leaf is computed from the receipt's own fields, the
// Merkle path comes from the receipt file or from r0's public list, and the root is read from the contracts named
// here. The list holds every anchored leaf and is the same for everyone, so asking for it says nothing. The node (in the
// app: r0's relay, which does not know who asks) sees which batch is read; a batch of one is a single receipt.
// MAIN1 (2026-12-21): new batches go to Base mainnet; the batches anchored on Base Sepolia before stay checkable there.
import { contentHash, hashPair, leafOf, receiptHash, reasoningHash, verifyProof, type Receipt, type ReceiptProof } from './receipt.ts';
import { hexToBytes } from './bytes.ts';

export const BASE_SEPOLIA = 84532;
export const BASE_MAINNET = 8453;
/** The anchor contract on each chain r0 has used. Only these count, whatever a file or a list names. */
export const ANCHOR_CHAINS: Record<number, { contract: string; name: string; explorer: string; test: boolean }> = {
  [BASE_MAINNET]: { contract: '0x9a9ca74d4927d2b8636e1faaf253b30f5fe58a55', name: 'Base', explorer: 'https://basescan.org', test: false },
  [BASE_SEPOLIA]: { contract: '0x0f1a3f0e73a25529cb7dc5c2f5b3e7ba96702023', name: 'Base Sepolia', explorer: 'https://sepolia.basescan.org', test: true },
};
/** Where new batches go; the other chain is checked for older receipts. */
export const CURRENT_CHAIN = BASE_MAINNET;
/** The Base Sepolia contract (history, before MAIN1). */
export const ANCHOR_CONTRACT = ANCHOR_CHAINS[BASE_SEPOLIA].contract;
export const MAINNET_ANCHOR_CONTRACT = ANCHOR_CHAINS[BASE_MAINNET].contract;
/** The chain's name in sentences: "Base" or "Base Sepolia (a test network)". */
export const chainText = (chainId: number) => ANCHOR_CHAINS[chainId] ? `${ANCHOR_CHAINS[chainId].name}${ANCHOR_CHAINS[chainId].test ? ' (a test network)' : ''}` : `chain ${chainId}`;
export const explorerTx = (chainId: number, tx: string) => ANCHOR_CHAINS[chainId] ? `${ANCHOR_CHAINS[chainId].explorer}/tx/${tx}` : undefined;
export const ANCHORED_AT = '0x9591a610';                                                        // anchoredAt(bytes32)
export const ROOT_ANCHORED = '0xe3a84efc575d00cb7416d7846cd945a021d9ea50abadeebe3ca430471eaf5694'; // event RootAnchored
export const EVERY_MIN = 60;

export interface AnchorList {
  v: 1; chainId: number; contract: string;
  /** every receipt r0 signed up to this time (unix ms) is in a batch below */ upTo: number;
  /** next round (unix ms) */ nextAt: number;
  /** ANCHOR-1min: the interval between rounds (ms); with it a list file written a while ago still gives the real next round */ every?: number;
  batches: { leaves: string[]; tx: string; /** where to look; both are checked on the chain */ block?: number; batch?: number; /** U-count: how many of the leaves are r0's own test requests, as r0 says (not on the chain); absent on batches before 2026-12-24 */ own?: number; /** X402-notary: how many leaves are notary entries, not receipts (not counted on the chain) */ notary?: number; /** REVIEW-B: unix s when r0 saw the batch mined, as r0 says (the contract's own time is read on a check) */ at?: number }[];
}
export type AnchorOutcome =
  | { state: 'anchored'; proof: ReceiptProof; time: number; batch?: number; block?: number; /** the file holds reasoning the receipt does not cover */ uncovered?: true; chainId: number }
  | { state: 'pending'; minutes: number }
  /** `file`: the file contradicts itself (changed fields or conversation); the chain was not read (NIGHT-4h) */
  | { state: 'mismatch'; why: string; file?: boolean }
  | { state: 'before'; why: string }
  | { state: 'unknown'; why: string };
export interface AnchorSource {
  /** JSON-RPC read on the given chain (8453 Base, 84532 Base Sepolia) */ rpc: (method: string, params: unknown[], chainId: number) => Promise<unknown>;
  /** r0's public list of batches on that chain */ list: (chainId: number) => Promise<unknown>;
  now?: () => number;
}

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

/** When the next round really is: a list file is only rewritten when something changed, so its nextAt can lie in the
 *  past; rounds go on every `every` ms after it. */
export function nextRound(l: Pick<AnchorList, 'nextAt' | 'every'>, now: number): number {
  const e = l.every;
  if (l.nextAt >= now || !(typeof e === 'number' && e >= 1000 && e <= 86_400_000)) return l.nextAt;
  return l.nextAt + Math.ceil((now - l.nextAt) / e) * e;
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
  const ok = typeof a === 'object' && a.v === 1 && !!ANCHOR_CHAINS[a.chainId] && typeof a.root === 'string' && HEX32.test(a.root)
    && Array.isArray(a.proof) && a.proof.length <= MAX_PATH && a.proof.every((p) => typeof p === 'string' && HEX32.test(p));
  return ok ? a : 'bad';
}

const num = (x: unknown): number => { if (typeof x !== 'string' || !/^0x[0-9a-fA-F]{1,64}$/.test(x)) throw new Error('unexpected answer from the node'); return Number(BigInt(x)); };

export async function checkAnchor(r: Receipt, s: AnchorSource): Promise<AnchorOutcome> {
  const now = (s.now ?? Date.now)();
  if (!r || typeof r !== 'object' || !r.core || typeof r.core !== 'object' || (r.core as { kind?: unknown }).kind !== 'r0-answer-receipt') throw new Error('this is not an r0 receipt');
  const rh = receiptHash(r.core), leaf = leafOf(rh);
  // What the file says about itself first: a changed file never matches the chain, whatever the chain holds.
  if (typeof r.receiptHash === 'string' && r.receiptHash.toLowerCase() !== rh) return { state: 'mismatch', why: 'the fields of this receipt were changed after r0 signed it', file: true };
  // Content that cannot be checked must not look checked: without its salt, or with reasoning no hash covers.
  if (r.content && !r.salt) return { state: 'mismatch', why: 'the conversation in this file cannot be checked against the receipt: the number needed for that (salt) was removed', file: true };
  if (r.salt && r.content) {
    let same = false, thought = true;
    try {
      same = contentHash(hexToBytes(r.salt), r.content.messages, r.content.answer) === r.core.contentHash;
      if (r.core.reasoningHash !== undefined) thought = !!r.content.reasoning && reasoningHash(hexToBytes(r.salt), r.content.reasoning) === r.core.reasoningHash;
    } catch { /* malformed: not the same */ }
    if (!same) return { state: 'mismatch', why: 'the conversation in this file is not the one the receipt was made for', file: true };
    if (!thought) return { state: 'mismatch', why: "the model's reasoning in this file is not the one the receipt was made for", file: true };
  }

  const saved = savedProof(r);
  let p: ReceiptProof | undefined, fromList = false;
  if (saved === 'bad') return { state: 'mismatch', why: 'the proof in this file is damaged' };
  if (saved) {
    if (!verifyProof(leaf, saved.proof, saved.root)) return { state: 'mismatch', why: 'the proof in this file does not lead from this receipt to its batch' };
    p = saved;
  } else {
    // Both lists are read (the same for everyone), so which one holds the receipt is not revealed by asking.
    const read = async (id: number) => { try { const l = parseList(await s.list(id)); return l && l.chainId === id ? l : undefined; } catch { return undefined; } };
    const [cur, old] = await Promise.all([read(CURRENT_CHAIN), read(BASE_SEPOLIA)]);
    const hit = [cur, old].find((l) => l?.batches.some((x) => x.leaves.includes(leaf)));
    const list = hit ?? (cur && old ? cur : undefined);
    if (!list) return (r.format ?? 1) >= 2 ? { state: 'unknown', why: "this file has no proof in it, and r0's public list of batches could not be read" }
      : { state: 'before', why: "this receipt was issued before proofs were part of the file, and r0's public list of batches could not be read" };
    const b = list.batches.find((x) => x.leaves.includes(leaf));
    if (!b) {
      const at = Date.parse(r.core.answeredAt);
      // Ten minutes of tolerance: the time in the receipt is from the device that got the answer.
      const old = list.upTo - at; // from a day on, a wrong clock no longer explains it
      if (old >= 600_000 && old < 86_400_000) return { state: 'unknown', why: "r0's list does not hold it, although receipts from that time should be there. The clock of the device that got the answer may have been wrong; if it is still missing after the next batch, r0 did not anchor it or the file was changed" };
      if (!(old >= 86_400_000)) return { state: 'pending', minutes: Math.max(1, Math.min(EVERY_MIN, Math.ceil((nextRound(list, now) - now) / 60_000))) };
      return { state: 'mismatch', why: 'no batch contains it, although receipts from that time should be anchored' };
    }
    const { root, proofs } = buildTree(b.leaves);
    p = { v: 1, chainId: list.chainId, contract: ANCHOR_CHAINS[list.chainId].contract, root, proof: proofs.get(leaf)!, tx: b.tx, ...(Number.isSafeInteger(b.block) ? { block: b.block } : {}) };
    fromList = true;
  }

  // Only r0's contract on that chain counts, whatever the file or the list names.
  const chainId = p.chainId, CONTRACT = ANCHOR_CHAINS[chainId].contract;
  let time: number;
  try { time = num(await s.rpc('eth_call', [{ to: CONTRACT, data: ANCHORED_AT + p.root.slice(2) }, 'latest'], chainId)); }
  catch (e: any) { return { state: 'unknown', why: `${ANCHOR_CHAINS[chainId].name} could not be read (${String(e?.message ?? e).slice(0, 80)})` }; }
  if (!time) return { state: 'mismatch', why: fromList ? "the contract does not hold the batch r0's list names" : 'the contract does not hold the batch this file names' };

  // Batch number and block come from the event itself; without them the answer above still stands.
  let batch: number | undefined, block: number | undefined, tx: string | undefined;
  if (Number.isSafeInteger(p.block) && p.block! > 0) try {
    const at = '0x' + p.block!.toString(16);
    const logs = await s.rpc('eth_getLogs', [{ address: CONTRACT, fromBlock: at, toBlock: at, topics: [ROOT_ANCHORED, null, p.root] }], chainId) as any[];
    const l = Array.isArray(logs) ? logs.find((x) => String(x?.address).toLowerCase() === CONTRACT && x.topics?.[0] === ROOT_ANCHORED && String(x.topics?.[2]).toLowerCase() === p!.root) : undefined;
    if (l) { batch = num(l.topics[1]); block = num(l.blockNumber); tx = HEX32.test(String(l.transactionHash)) ? l.transactionHash : undefined; }
  } catch { /* shown without them */ }
  const { batch: _b, block: _k, tx: _t, ...base } = p;
  const sure: ReceiptProof = { ...base, contract: CONTRACT, ...(batch !== undefined ? { batch } : {}), ...(block !== undefined ? { block } : p.block !== undefined ? { block: p.block } : {}), ...(tx ?? (fromList && p.tx) ? { tx: tx ?? p.tx } : {}) }; // never a transaction only the file names
  return { state: 'anchored', proof: sure, time, batch, block, chainId, ...(r.content?.reasoning && r.core.reasoningHash === undefined ? { uncovered: true as const } : {}) };
}

const day = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
/** The result in plain words, the same in the app, on proof.r0.computer and on the command line. */
export function anchorWords(o: AnchorOutcome): { title: string; text: string } {
  switch (o.state) {
    case 'anchored': return { title: `Anchored on ${ANCHOR_CHAINS[o.chainId]?.name ?? 'Base'}${o.batch !== undefined ? ` in batch ${o.batch}, block ${o.block!.toLocaleString('en-US')}` : ''}`, text: `The fingerprint of this receipt is part of a batch stored on ${chainText(o.chainId)} on ${day(o.time)}. The receipt has not changed since then.${o.uncovered ? ' The reasoning in this file is not covered by the receipt, so it could have been changed.' : ''}` };
    case 'pending': return { title: `Not anchored yet (next batch in about ${o.minutes} min)`, text: 'r0 usually puts new receipts on Base within a minute. Check again after that.' };
    // NIGHT-4h: a file that contradicts itself was never compared with the chain; saying "does not match the chain"
    // made a changed conversation read like a chain fact (also for receipts not anchored yet)
    case 'mismatch': return o.file
      ? { title: 'This file was changed', text: `${o.why[0].toUpperCase()}${o.why.slice(1)}. A changed file cannot match the chain, so the chain was not read.` }
      : { title: 'Does not match the chain', text: `${o.why[0].toUpperCase()}${o.why.slice(1)}.` };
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
