// REVIEW-B: the receipt sheet's "on Base" line without a tap. Learnt only from r0's public lists of all batches (the
// same for everyone, both chains asked), the way proof.r0.computer does it, so r0 is not told which receipt is open.
// What the list says is r0's word; "Check on Base" then reads the batch's root from the contract.
import type { Receipt } from '../../../attest/src/receipt.ts';
import { leafOf, receiptHash } from '../../../attest/src/receipt.ts';
import { parseList, nextRound, CURRENT_CHAIN, BASE_SEPOLIA, type AnchorList } from '../../../attest/src/anchorCheck.ts';

export type ListState =
  | { state: 'pending'; nextAt: number }
  | { state: 'listed'; chainId: number; batch?: number; tx: string; at?: number }
  | { state: 'unknown' };

/** Where the receipt is, as the two public lists say. `get` fetches one list (by chain id). */
export async function listState(r: Receipt, get: (chainId: number) => Promise<unknown>, now = Date.now()): Promise<ListState> {
  let leaf: string;
  try { leaf = leafOf(receiptHash(r.core)); } catch { return { state: 'unknown' }; }
  const read = async (id: number) => { try { const l = parseList(await get(id)); return l && l.chainId === id ? l : undefined; } catch { return undefined; } };
  const [cur, old] = await Promise.all([read(CURRENT_CHAIN), read(BASE_SEPOLIA)]);
  for (const l of [cur, old]) {
    const b = l?.batches.find((x) => x.leaves.includes(leaf));
    if (l && b) return { state: 'listed', chainId: l.chainId, tx: b.tx, ...(b.batch !== undefined ? { batch: b.batch } : {}), ...(Number.isSafeInteger(b.at) ? { at: b.at } : {}) };
  }
  if (!cur) return { state: 'unknown' };
  const gap = cur.upTo - Date.parse(r.core.answeredAt);
  return gap < 600_000 ? { state: 'pending', nextAt: nextRound(cur as AnchorList, now) } : { state: 'unknown' }; // a later miss: "Check on Base" says why
}

const utc = (s: number) => new Date(s * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';

/** The line for the sheet. */
export function listWords(s: ListState, now = Date.now()): string | undefined {
  if (s.state === 'pending') {
    const min = Math.min(60, Math.ceil((s.nextAt - now) / 60_000)); // as "Check on Base" says it
    return min <= 1 ? 'Goes on Base in about a minute' : `Goes on Base in about ${min} min`;
  }
  if (s.state === 'listed') return s.at ? `On Base since ${utc(s.at)}` : `On Base${s.batch !== undefined ? `, batch ${s.batch}` : ''}`;
  return undefined;
}
