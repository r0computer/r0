// NIGHT-2e: follow a transaction the user sent from their own wallet until the network has an answer.
// Phone wallets offer "Speed up" and "Cancel" on a pending transaction: both send a new transaction with the same nonce
// and a new hash, so the hash r0 was given never gets a receipt. Before, the card waited 3 minutes and said "No
// confirmation", although the sped-up transaction had landed seconds after (and a multi-step swap stopped there).
// Now the account's nonce is read along with the receipt: once the network has used the nonce and the hash r0 knows
// still has no receipt (seen three times, as the nodes behind one address are not all at the same block), the
// transaction was replaced. The caller then checks the effect it expects (an allowance, a balance) instead of a hash.
// Read-only calls only (eth_getTransactionReceipt, eth_getTransactionByHash, eth_getTransactionCount), all on the
// relay's allow list.

export type TxRead = (calls: { method: string; params: unknown[] }[]) => Promise<{ result?: unknown; error?: string }[]>;

export type TxWatch =
  | { state: 'done' | 'reverted'; hash: string }
  /** the network used this transaction's nonce for another one (the wallet sped it up or cancelled it) */
  | { state: 'replaced'; hash: string }
  /** no answer in time; `known` says whether the network had seen the transaction at all */
  | { state: 'unseen'; hash: string; known: boolean };

export interface WatchOpts {
  pollMs?: number;
  waitMs?: number;
  /** called once when `slowMs` has passed without an answer (the card can say it keeps looking) */
  onSlow?: () => void;
  slowMs?: number;
  /** false when the card was closed: stop asking */
  open?: () => boolean;
}

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const qty = (v: unknown): bigint | undefined => (typeof v === 'string' && /^0x[0-9a-fA-F]+$/.test(v) ? BigInt(v) : undefined);

export async function watchTx(read: TxRead, hash: string, from: string, o: WatchOpts = {}): Promise<TxWatch> {
  const end = Date.now() + (o.waitMs ?? 180_000);
  const slowAt = Date.now() + (o.slowMs ?? Infinity);
  let nonce: bigint | undefined, known = false, used = 0, slow = false;
  for (;;) {
    const calls = [{ method: 'eth_getTransactionReceipt', params: [hash] }];
    if (nonce === undefined) calls.push({ method: 'eth_getTransactionByHash', params: [hash] });
    else calls.push({ method: 'eth_getTransactionCount', params: [from, 'latest'] });
    const [r, x] = await read(calls).catch(() => [] as { result?: unknown }[]);
    const st = (r?.result as { status?: unknown } | null | undefined)?.status;
    if (st === '0x1' || st === 1 || st === 'success') return { state: 'done', hash };
    if (st === '0x0' || st === 0 || st === 'reverted') return { state: 'reverted', hash };
    if (nonce === undefined) {
      const t = x?.result as { nonce?: unknown; from?: unknown } | null | undefined;
      const n = qty(t?.nonce);
      if (n !== undefined) { nonce = n; known = true; }
    } else {
      const count = qty(x?.result);
      // the nonce is used and our hash has no receipt: three times in a row before calling it replaced
      used = count !== undefined && count > nonce ? used + 1 : 0;
      if (used >= 3) return { state: 'replaced', hash };
    }
    if (Date.now() >= end) return { state: 'unseen', hash, known };
    if (o.open && !o.open()) return { state: 'unseen', hash, known };
    if (!slow && Date.now() >= slowAt) { slow = true; o.onSlow?.(); }
    await sleep(o.pollMs ?? 2000);
  }
}

/** approve(spender, amount) call data, or undefined for anything else. */
export function approveArgs(data: string): { spender: string; amount: bigint } | undefined {
  const d = data.toLowerCase();
  if (!d.startsWith('0x095ea7b3') || d.length !== 10 + 128) return undefined;
  return { spender: '0x' + d.slice(10 + 24, 10 + 64), amount: BigInt('0x' + d.slice(10 + 64)) };
}

/** allowance(owner, spender) on a token, or undefined when it could not be read. */
export async function readAllowanceOf(read: TxRead, token: string, owner: string, spender: string): Promise<bigint | undefined> {
  const pad = (a: string) => a.slice(2).toLowerCase().padStart(64, '0');
  const [r] = await read([{ method: 'eth_call', params: [{ to: token, data: '0xdd62ed3e' + pad(owner) + pad(spender) }, 'latest'] }]).catch(() => [] as { result?: unknown }[]);
  return typeof r?.result === 'string' && /^0x[0-9a-fA-F]{1,64}$/.test(r.result) ? BigInt(r.result) : undefined;
}

/** After a replaced approve(spender, amount): did the allowance end up where that transaction would have put it?
 *  Read a few times, as a node may lag a block behind. */
export async function approvalLanded(read: TxRead, token: string, owner: string, data: string, o: { tries?: number; pollMs?: number } = {}): Promise<boolean | undefined> {
  const a = approveArgs(data);
  if (!a) return undefined;
  let seen: bigint | undefined;
  for (let i = 0; i < (o.tries ?? 3); i++) {
    seen = await readAllowanceOf(read, token, owner, a.spender);
    if (seen !== undefined && seen === a.amount) return true;
    if (i < (o.tries ?? 3) - 1) await sleep(o.pollMs ?? 2000);
  }
  return seen === undefined ? undefined : false;
}

/** Sentences shared by the cards. */
export const REPLACED_NOTE = 'Your wallet replaced this transaction with a new one (sped up or cancelled).';
export const slowNote = (minutes: number) => `Not confirmed after ${minutes} minutes. r0 keeps checking while this stays open; your wallet's activity list shows it too.`;
export function unseenText(w: { known: boolean }, minutes: number, again: string): string {
  return w.known
    ? `Not confirmed after ${minutes} minutes. It may still land: check your wallet's activity list before you ${again}.`
    : `The network has not seen this transaction after ${minutes} minutes: your wallet may have dropped it. Check its activity list before you ${again}.`;
}
