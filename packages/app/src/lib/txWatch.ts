// NIGHT-2e: follow a transaction the user sent from their own wallet until the network has an answer.
// Phone wallets offer "Speed up" and "Cancel" on a pending transaction: both send a new transaction with the same nonce
// and a new hash, so the hash r0 was given never gets a receipt. Before, the card waited 3 minutes and said "No
// confirmation", although the sped-up transaction had landed seconds after (and a multi-step swap stopped there).
// Now the account's nonce is read along with the receipt: once the network has used the nonce and the hash r0 knows
// still has no receipt (seen three times, as the nodes behind one address are not all at the same block), the
// transaction was replaced. The caller then checks the effect it expects (an allowance, a balance) instead of a hash.
// Read-only calls only (eth_getTransactionReceipt, eth_getTransactionByHash, eth_getTransactionCount), all on the
// relay's allow list.

import { shownDeadline } from './shownTime.ts';
type Deadline = ReturnType<typeof shownDeadline>;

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
  // NIGHT-51b: waits count visible time only (a frozen background page must not run them out unseen)
  const end = shownDeadline(o.waitMs ?? 180_000), slowAt = shownDeadline(o.slowMs ?? Infinity);
  try { return await watchTxLoop(read, hash, from, o, end, slowAt); } finally { end.stop(); slowAt.stop(); }
}

async function watchTxLoop(read: TxRead, hash: string, from: string, o: WatchOpts, end: Deadline, slowAt: Deadline): Promise<TxWatch> {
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
    if (end.passed()) return { state: 'unseen', hash, known };
    if (o.open && !o.open()) return { state: 'unseen', hash, known };
    if (!slow && slowAt.passed()) { slow = true; o.onSlow?.(); }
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

// NIGHT-2af: approval and trade sent together in one wallet prompt (EIP-5792 wallet_sendCalls) are followed with
// wallet_getCallsStatus. Before, that path gave up after 3 minutes with 'No confirmation' and no word that the trade
// may still land (the user could tap Buy and buy twice), called a batch the wallet never sent (status 400) 'reverted
// onchain', called a confirmed batch without receipts a success, and kept asking the wallet after the card was closed.
// Now it waits as long as the one-by-one path (15 minutes, a note after 3), stops when the card closes, reads the
// status codes as EIP-5792 defines them, and, when the wallet cannot report a status, checks whether the bought
// token arrived.

export type CallsWatch =
  /** every call ran (receipts all successful) */
  | { state: 'done'; hashes: string[] }
  /** 400: the wallet did not put the calls onchain and will not retry */
  | { state: 'not-sent'; hashes: string[] }
  /** 500: reverted onchain */
  | { state: 'reverted'; hashes: string[] }
  /** 600: some calls ran, some reverted */
  | { state: 'partial'; hashes: string[] }
  /** the wallet reported no usable answer in time (or the card was closed); `told` says whether it ever reported the batch */
  | { state: 'unseen'; hashes: string[]; told: boolean };

export interface CallsOpts extends WatchOpts {
  /** read by the caller when the wallet cannot report: true once the effect of the calls is seen onchain */
  landed?: () => Promise<boolean | undefined>;
}

const okReceipt = (x: any) => x?.status === '0x1' || x?.status === 1 || x?.status === 'success';

export async function watchCalls(request: (a: { method: string; params: unknown[] }) => Promise<any>, id: string, o: CallsOpts = {}): Promise<CallsWatch> {
  const end = shownDeadline(o.waitMs ?? 15 * 60_000), slowAt = shownDeadline(o.slowMs ?? Infinity);
  try { return await watchCallsLoop(request, id, o, end, slowAt); } finally { end.stop(); slowAt.stop(); }
}

async function watchCallsLoop(request: (a: { method: string; params: unknown[] }) => Promise<any>, id: string, o: CallsOpts, end: Deadline, slowAt: Deadline): Promise<CallsWatch> {
  let told = false, misses = 0, slow = false, hashes: string[] = [];
  for (;;) {
    const r = await request({ method: 'wallet_getCallsStatus', params: [id] }).catch(() => undefined);
    const st = r?.status;
    if (r && typeof r === 'object' && st !== undefined) {
      told = true; misses = 0;
      const rc: any[] = Array.isArray(r.receipts) ? r.receipts : [];
      hashes = rc.map((x) => x?.transactionHash).filter((h): h is string => typeof h === 'string');
      const code = typeof st === 'number' ? st : st === 'CONFIRMED' ? 200 : st === 'PENDING' ? 100 : NaN;
      if (code >= 200 && code < 300) {
        if (rc.length && rc.every(okReceipt)) return { state: 'done', hashes };
        if (rc.some(okReceipt)) return { state: 'partial', hashes };
        if (rc.length) return { state: 'reverted', hashes };
        // confirmed without receipts: judged by the effect
        const l = await o.landed?.().catch(() => undefined);
        if (l === true) return { state: 'done', hashes };
      } else if (code >= 400 && code < 500) return { state: 'not-sent', hashes };
      else if (code >= 500 && code < 600) return { state: 'reverted', hashes };
      else if (code >= 600 && code < 700) return { state: 'partial', hashes };
    } else if (++misses >= 3 && misses % 5 === 3 && o.landed) {
      // the wallet forgot the id or cannot report: has the trade's effect landed? (every 5th try, reads go through the relay)
      if ((await o.landed().catch(() => undefined)) === true) return { state: 'done', hashes };
    }
    if (end.passed()) return { state: 'unseen', hashes, told };
    if (o.open && !o.open()) return { state: 'unseen', hashes, told };
    if (!slow && slowAt.passed()) { slow = true; o.onSlow?.(); }
    await sleep(o.pollMs ?? 2000);
  }
}
