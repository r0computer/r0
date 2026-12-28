// W-suite B1: revoke one approval from the approvals view, as a transaction the user signs in their own wallet.
// Off until the owner writes TRADE GO: the gateway publishes `walletActions` in /config only then (R0_WALLET_ACTIONS=1).
// What makes it safe by construction: the only transaction this file builds is approve(spender, 0) on a token from the
// fixed list in walletInsight.ts, with the spender read from the chain (the Approval log or a well-known contract),
// never from chat text, a model answer or a web page. It can lower an allowance to zero and nothing else: no amount,
// no recipient, no ETH value. r0 never signs: the wallet asks the user, and the user can say no.
// Before the wallet is asked: the wallet's account must be the address that was checked, the wallet is put on the
// approval's network, today's allowance is read again (already zero: nothing to send), and the transaction is run once
// on a copy of the latest state (eth_simulateV1 through the relay); it must succeed and leave the allowance at zero.
// After: the receipt, then the allowance is read back and shown.
import { TOKENS, CHAIN_NAME, type ChainId, type Reader, type Approval } from './walletInsight.ts';
import { REPLACED_NOTE, slowNote, watchTx } from './txWatch.ts';
import { type Eth, WalletError, walletAccount, ensureChain, stillSame, stillWaiting, TX_WAIT_NOTE, isDeclined, walletCode, afterTxError, txHashOf, NO_HASH, txRefusal } from './walletAsk.ts';

export const CHAIN_IDS: Record<ChainId, number> = { base: 8453, ethereum: 1 };
const APPROVE = '0x095ea7b3', ALLOWANCE = '0xdd62ed3e';
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const pad32 = (hex: string) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0');
const APPROVAL_TOPIC = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925';

export interface RevokeTx { chain: ChainId; chainId: number; to: string; data: `0x${string}`; tokenName: string; spender: string }

/** The one transaction: approve(spender, 0) on a listed token. Throws for a token outside the fixed list or a bad
 *  spender, so nothing else can ever be built here. */
export function revokeTx(chain: ChainId, a: Pick<Approval, 'token' | 'spender'>): RevokeTx {
  const t = TOKENS[chain]?.find((x) => x.address.toLowerCase() === String(a.token).toLowerCase());
  if (!t) throw new Error('This token is not on r0\'s list, so r0 does not build a transaction for it. Nothing was sent.');
  if (!ADDR.test(a.spender) || /^0x0{40}$/.test(a.spender)) throw new Error('The spender address could not be read. Nothing was sent.');
  return { chain, chainId: CHAIN_IDS[chain], to: t.address, data: `${APPROVE}${pad32(a.spender)}${'0'.repeat(64)}` as `0x${string}`, tokenName: t.symbol, spender: a.spender.toLowerCase() };
}

/** Today's allowance of (owner -> spender) on the token, or undefined when it could not be read. */
export async function readAllowance(read: Reader, tx: RevokeTx, owner: string): Promise<bigint | undefined> {
  const [r] = await read(tx.chain, [{ method: 'eth_call', params: [{ to: tx.to, data: ALLOWANCE + pad32(owner) + pad32(tx.spender) }, 'latest'] }]);
  return typeof r?.result === 'string' && /^0x[0-9a-fA-F]{1,64}$/.test(r.result) ? BigInt(r.result) : undefined;
}

/** The revoke run once on a copy of the latest state. ok only when it succeeds and emits Approval(owner, spender, 0)
 *  from the token: a token that ignores approve(…, 0) or reverts is stopped before the wallet is asked. */
export async function simulateRevoke(read: Reader, tx: RevokeTx, owner: string): Promise<{ ok: true } | { ok: false; why: string }> {
  const [r] = await read(tx.chain, [{ method: 'eth_simulateV1', params: [{ blockStateCalls: [{ calls: [{ from: owner, to: tx.to, data: tx.data }] }], traceTransfers: true, validation: false }, 'latest'] }]);
  if (r?.error) return { ok: false, why: `the node could not run it (${String(r.error).slice(0, 80)})` };
  // the gateway passes on the calls of the one simulated block (chainRead.ts trimSimulation)
  const call = (Array.isArray(r?.result) ? (r!.result as any[])[0] : undefined) as any;
  if (!call) return { ok: false, why: 'the node gave no result' };
  const reason = (e: unknown) => String(e && typeof e === 'object' ? (e as { message?: unknown }).message ?? JSON.stringify(e) : e).slice(0, 80);
  if (call.status !== '0x1') return { ok: false, why: `it would fail${call.error ? ` (${reason(call.error)})` : ''}` };
  const zeroed = (call.logs ?? []).some((l: any) => String(l?.address).toLowerCase() === tx.to.toLowerCase() && Array.isArray(l.topics)
    && String(l.topics[0]).toLowerCase() === APPROVAL_TOPIC && String(l.topics[1]).toLowerCase() === '0x' + pad32(owner)
    && String(l.topics[2]).toLowerCase() === '0x' + pad32(tx.spender) && BigInt(l.data && l.data !== '0x' ? l.data : '0x0') === 0n);
  return zeroed ? { ok: true } : { ok: false, why: 'it would not set the allowance to zero' };
}

export type RevokeStep = 'checking' | 'sign' | 'mining';
export type RevokeResult =
  | { state: 'done'; hash: string; after?: bigint }
  | { state: 'already'; }
  | { state: 'reverted'; hash: string }
  | { state: 'unseen'; hash: string; known?: boolean }
  /** NIGHT-2e: the wallet sped it up or cancelled it; `after` is the allowance read once the nonce was used */
  | { state: 'replaced'; hash: string; after?: bigint };

export interface RevokeOpts { pollMs?: number; waitMs?: number; onStep?: (s: RevokeStep, note?: string) => void; open?: () => boolean }

/** Runs the whole revoke. Throws an Error with a plain sentence that always says whether anything was sent. */
export async function revokeApproval(eth: Eth, read: Reader, owner: string, chain: ChainId, a: Pick<Approval, 'token' | 'spender'>, o: RevokeOpts = {}): Promise<RevokeResult> {
  const tx = revokeTx(chain, a), net = CHAIN_NAME[chain];
  const step = o.onStep ?? (() => {});
  step('checking');
  let sent = false;
  try {
    const acct = await walletAccount(eth);
    if (acct.toLowerCase() !== owner.toLowerCase())
      throw new WalletError(`Your wallet is on ${acct.slice(0, 6)}…${acct.slice(-4)}, but these approvals belong to ${owner.slice(0, 6)}…${owner.slice(-4)}. Only that account can revoke them. Nothing was sent. Switch accounts in the wallet, then tap Revoke again.`);
    await ensureChain(eth, tx.chainId);
    const now = await readAllowance(read, tx, owner);
    if (now === 0n) return { state: 'already' };
    if (now === undefined) throw new Error(`Today's allowance could not be read from ${net}. Nothing was sent. Try again in a minute.`);
    const sim = await simulateRevoke(read, tx, owner).catch((e) => ({ ok: false as const, why: String(e?.message ?? e).slice(0, 80) }));
    if (!sim.ok) throw new Error(`The revoke was tried on a copy of ${net} first and ${sim.why}. Nothing was sent.`);
    if (o.open && !o.open()) throw new Error('Closed. Nothing was sent.');
    await stillSame(eth, owner, tx.chainId, 'Nothing was sent.');
    step('sign', 'Confirm it in your wallet: approve, amount 0.');
    const quiet = stillWaiting(() => step('sign', TX_WAIT_NOTE));
    const answer = await eth.request({ method: 'eth_sendTransaction', params: [{ from: owner, to: tx.to, data: tx.data, value: '0x0', chainId: '0x' + tx.chainId.toString(16) }] }).finally(quiet)
      .catch((e: unknown) => { throw txRefusal(e, { chainId: tx.chainId }) ?? e; }); // NIGHT-2ac
    const hash = txHashOf(answer);
    if (!hash) throw new WalletError(NO_HASH);
    sent = true;
    step('mining', 'Sent. Waiting for the network.');
    const w = await watchTx((c) => read(chain, c), hash, owner, { pollMs: o.pollMs, waitMs: o.waitMs ?? 600_000, slowMs: 180_000, open: o.open,
      onSlow: () => step('mining', slowNote(3)) });
    if (w.state === 'done') return { state: 'done', hash, after: await readAllowance(read, tx, owner).catch(() => undefined) };
    if (w.state === 'reverted') return { state: 'reverted', hash };
    if (w.state === 'replaced') {
      // a node may be a block behind: read up to three times for the zero
      let after: bigint | undefined;
      for (let i = 0; i < 3; i++) {
        after = await readAllowance(read, tx, owner).catch(() => undefined);
        if (after === 0n) break;
        await new Promise((ok) => setTimeout(ok, o.pollMs ?? 2000));
      }
      return { state: 'replaced', hash, after };
    }
    return { state: 'unseen', hash, known: w.state === 'unseen' ? w.known : undefined };
  } catch (e: any) {
    if (sent) throw e;
    if (e instanceof WalletError && e.code !== 4100) throw e;
    if (isDeclined(e) || (walletCode(e) === undefined && /reject|denied|cancel/i.test(String(e?.message)) && !(e instanceof WalletError))) throw new WalletError('You declined in the wallet. Nothing was sent.');
    if (walletCode(e) !== undefined) throw await afterTxError(eth, e, 'The wallet did not send it');
    throw e;
  }
}

/** One plain sentence for the result, shown under the row. */
export function resultText(r: RevokeResult, tokenName: string, chain: ChainId): string {
  const net = CHAIN_NAME[chain];
  switch (r.state) {
    case 'already': return `Already zero on ${net} today. Nothing was sent.`;
    case 'reverted': return `The transaction failed on ${net} (reverted): the allowance did not change. Only the network fee was paid.`;
    case 'unseen': return r.known === false
      ? `The network has not seen this transaction after 10 minutes: your wallet may have dropped it. Check its activity list before trying again.`
      : `Sent, but not confirmed after 10 minutes. It may still land: check your wallet's activity list before trying again.`;
    case 'replaced': return r.after === 0n ? `${REPLACED_NOTE} The allowance is 0 now: the spender can no longer take your ${tokenName}.`
      : r.after === undefined ? `${REPLACED_NOTE} The allowance could not be read back; check again in a minute.`
      : `${REPLACED_NOTE} The allowance did not change (it was probably a cancel). Tap Revoke to try again.`;
    case 'done': return r.after === 0n ? `Revoked on ${net}: the spender can no longer take your ${tokenName}.`
      : r.after === undefined ? `Confirmed on ${net}. The allowance could not be read back; check again in a minute.`
      : `Confirmed on ${net}, but the allowance reads ${r.after} again: something approved it after. Check your wallet.`;
  }
}
