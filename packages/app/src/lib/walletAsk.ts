// FIX-wallet4100: one place that talks to a browser wallet (EIP-1193) for accounts and message signatures, and turns
// wallet errors into plain sentences. Some wallets (MetaMask's in-app browser on iOS) answer eth_requestAccounts with
// an account and then refuse personal_sign for it with 4100 "not authorized". Then r0 asks once for the account
// permission again (wallet_requestPermissions), reads eth_accounts again and retries the signature once. Never a loop,
// and never a transaction: for those the user taps again after the permission prompt.

import { shownTimer } from './shownTime.ts';

export type Eth = { request: (a: { method: string; params?: unknown[] }) => Promise<any> };

/** The EIP-1193 code of a wallet error, also when a wallet nests it (data.originalError, error, cause). */
export function walletCode(e: any): number | undefined {
  for (const x of [e, e?.data?.originalError, e?.data, e?.error, e?.cause, e?.cause?.data?.originalError]) {
    const c = x?.code;
    if (typeof c === 'number') return c;
    if (typeof c === 'string' && /^-?\d+$/.test(c)) return Number(c);
  }
  return undefined;
}
const NOT_AUTHORIZED = 4100, DECLINED = 4001, PENDING = -32002;

/** A wallet error said in one plain sentence. Errors r0 wrote itself (no wallet code) keep their text. */
export class WalletError extends Error {
  constructor(message: string, readonly code?: number) { super(message); this.name = 'WalletError'; }
}
export function plainWalletError(e: any, what = 'The wallet could not do this'): Error {
  if (e instanceof WalletError) return e;
  const c = walletCode(e);
  if (c === DECLINED) return new WalletError('You declined in the wallet. Nothing was signed or sent.', c);
  if (c === NOT_AUTHORIZED) return new WalletError('The wallet did not allow this site to use your account. Open the wallet, connect this site to the account, then try again.', c);
  if (c === PENDING) return new WalletError('The wallet already has a request waiting. Open the wallet app, finish or close it, then try again.', c);
  if (c === 4900 || c === 4901) return new WalletError('The wallet is not connected to a network right now. Open the wallet, then try again.', c);
  if (c === 4902) return new WalletError('The wallet does not know this network yet. Add it in the wallet, then try again. Nothing was sent.', c);
  if (c === 4200) return new WalletError('This wallet does not support this request.', c);
  if (c !== undefined) return new WalletError(`${what}. Try again, or close and reopen the wallet.`, c);
  // no wallet code: r0's own message, or a wallet that gave no code; raw texts from wallets stay off the screen
  return e instanceof Error && !(e as any).walletRaw ? e : new WalletError(`${what}. Try again, or close and reopen the wallet.`);
}
export const isDeclined = (e: any) => walletCode(e) === DECLINED;

/** NIGHT-2ac: texts a wallet (or the node behind it) put in a refused transaction, from every place wallets nest them. */
function refusalText(e: any): string {
  const out: string[] = [];
  for (const x of [e, e?.data, e?.data?.originalError, e?.error, e?.error?.data, e?.cause, e?.cause?.data, e?.info?.error]) {
    if (typeof x === 'string') out.push(x);
    else if (x && typeof x === 'object') for (const k of ['message', 'shortMessage', 'details', 'reason']) if (typeof x[k] === 'string') out.push(x[k]);
  }
  return out.join(' | ').slice(0, 2000);
}

/** NIGHT-2ac: a wallet's refusal of a transaction (eth_sendTransaction, wallet_sendCalls) in one plain sentence that
 *  says what to do next. Before, every coded refusal said "Try again, or close and reopen the wallet", which is wrong
 *  for a transaction that would revert or that the account cannot pay (it fails again the same way), and misleading
 *  for "nonce too low" / "already known" (it may have been sent). `sent` says what was not sent (the flow knows); the
 *  4100 permission case, a waiting request (-32002) and a disconnected wallet are left to the usual sentences
 *  (returns undefined), as is anything not recognised. Never shows the wallet's raw text. */
export function txRefusal(e: any, o: { sent?: string; chainId?: number } = {}): WalletError | undefined {
  if (e instanceof WalletError) return undefined;
  const c = walletCode(e), t = refusalText(e), sent = o.sent ?? 'Nothing was sent.';
  const net = o.chainId === undefined ? 'this network' : netName(o.chainId);
  if (c === NOT_AUTHORIZED || c === PENDING || c === 4900 || c === 4901 || c === 4902) return undefined;
  if (c === DECLINED || c === 5000 || /user (rejected|denied|cancel)|rejected by (the )?user|denied by (the )?user|user cancell?ed|request rejected/i.test(t))
    return new WalletError(`You declined in the wallet. ${sent}`, DECLINED);
  if (/nonce too low|nonce has already been used|already known|known transaction|already imported|replacement transaction underpriced|nonce.*(expired|already)/i.test(t))
    return new WalletError('The wallet says a transaction with this number was already sent from this account, or is still waiting. It may have gone through: check the wallet\'s activity list before you try again.', c);
  if (/insufficient funds|not enough (eth|funds|balance) (for|to pay) (gas|the fee|fee)|gas \* price \+ value|exceeds the balance of the account/i.test(t))
    return new WalletError(`This account does not have enough ETH on ${net} for this and its network fee. ${sent} Add a little ETH to the account on ${net}, then try again.`, c);
  if (/max fee per gas less than block base fee|transaction underpriced|fee too low|feecap|max(Priority)?FeePerGas.*(low|below)/i.test(t))
    return new WalletError(`The network fee the wallet set was too low for ${net} right now. ${sent} Try again: the wallet sets a new fee.`, c);
  if (/chain ?id.*(mismatch|does not match|doesn't match|invalid)|invalid chain|wrong (chain|network)|does not match the (target|connected) chain/i.test(t))
    return new WalletError(`The wallet is on another network than this transaction. ${sent} Switch the wallet to ${net}, then try again.`, c);
  if (/exceeds balance|insufficient balance|transfer amount exceeds|balance too low/i.test(t))
    return new WalletError(`The account does not hold enough of this token for it. ${sent} Check the amount and the balance, then try again.`, c);
  if (/execution reverted|\brevert|always failing|cannot estimate gas|unpredictable_gas_limit|gas required exceeds|out of gas|intrinsic gas too low|transaction (would|will|may) fail/i.test(t))
    return new WalletError(`The wallet's check says this transaction would fail on ${net}, so it was not sent. ${sent} The same again will fail too: check the amount, the balance and that the account has a little ETH for the fee.`, c);
  return undefined;
}

/** NIGHT-2: how long r0 waits for a wallet that does not answer a request that sends nothing (accounts, network,
 *  message signature) before it gives the button back. A wallet app in the background, a locked wallet or a closed
 *  prompt can leave a request open for ever. Transactions are never given up on this way (see stillWaiting). */
export const walletWaitMs = (): number => Number((globalThis as any).__r0WalletWaitMs) || 60_000;
const secs = (ms: number) => `${Math.round(ms / 1000)} seconds`;
export const NO_ANSWER = -1; // r0's own code for "the wallet did not answer in time"
export function noAnswer(ms = walletWaitMs()): WalletError {
  return new WalletError(`The wallet has not answered for ${secs(ms)}. Open the wallet app (it may be locked or have a request waiting), close any open request, then try again. Nothing was signed or sent.`, NO_ANSWER);
}

async function ask(eth: Eth, method: string, params?: unknown[], waitMs = walletWaitMs()): Promise<any> {
  let stop = () => {};
  // NIGHT-51b: only time r0 is on screen counts (the user may be in the wallet app answering)
  const late = new Promise<never>((_, no) => { stop = shownTimer(waitMs, () => no(noAnswer(waitMs))); });
  try { return await Promise.race([eth.request(params ? { method, params } : { method }), late]); }
  catch (e: any) { if (e && typeof e === 'object' && !(e instanceof WalletError) && walletCode(e) === undefined) try { e.walletRaw = true; } catch { /* frozen */ } throw e; }
  finally { stop(); }
}

/** NIGHT-2aa: the hash a wallet answered eth_sendTransaction with, or undefined. Some in-app wallets resolve a closed
 *  sheet with null, '' or '0x' instead of a 4001 error, and a few return the hash in capitals; r0 follows only a real
 *  32-byte hash (lowercased) and never watches "null" for 15 minutes. */
export function txHashOf(v: unknown): string | undefined {
  return typeof v === 'string' && /^0x[0-9a-fA-F]{64}$/.test(v.trim()) ? v.trim().toLowerCase() : undefined;
}
/** The sentence for a wallet that answered a transaction without a hash: it may or may not have sent it. */
export const NO_HASH = 'The wallet closed without giving a transaction hash, so r0 cannot follow it. If you did not confirm, nothing was sent; if you did, check the wallet\'s activity list before you try again.';

/** For a transaction (never given up on, a late answer may still send it): calls `note` once the wallet has been
 *  quiet for half the wait, so the screen can say where to look. Returns a function that cancels the note. */
export function stillWaiting(note: () => void, ms = walletWaitMs() / 2): () => void {
  return shownTimer(ms, note);
}
export const TX_WAIT_NOTE = 'Still waiting for your wallet. Open the wallet app to confirm or decline it there. Closing this card does not cancel a request the wallet already has.';

/** Networks r0 asks a wallet to use, with what a wallet needs to add one it does not know. */
export const NETS: Record<number, { name: string; rpc: string; explorer: string }> = {
  8453: { name: 'Base', rpc: 'https://mainnet.base.org', explorer: 'https://basescan.org' },
  84532: { name: 'Base Sepolia (test network)', rpc: 'https://sepolia.base.org', explorer: 'https://sepolia.basescan.org' },
};
const OTHER: Record<number, string> = { 1: 'Ethereum', 10: 'OP Mainnet', 137: 'Polygon', 42161: 'Arbitrum One', 11155111: 'Sepolia' };
export const netName = (id: number | undefined) => id === undefined || Number.isNaN(id) ? 'an unknown network' : NETS[id]?.name ?? OTHER[id] ?? `network ${id}`;

/** The network the wallet is on now (a number), or NaN when the wallet gives something unreadable. */
export async function walletChainId(eth: Eth): Promise<number> {
  try { const c = await ask(eth, 'eth_chainId'); return typeof c === 'string' ? parseInt(c, 16) : typeof c === 'number' ? c : NaN; }
  catch (e) { throw plainWalletError(e, 'The wallet did not say which network it is on'); }
}

/** Puts the wallet on `want`: asks it to switch; a wallet that does not know the network is asked to add it (r0's
 *  known networks only), then to switch. Every refusal ends in a plain sentence that says nothing was sent and what to
 *  do next. Returns the network the wallet is on afterwards (always `want`). */
export async function ensureChain(eth: Eth, want: number): Promise<number> {
  const name = netName(want), hex = '0x' + want.toString(16);
  const before = await walletChainId(eth);
  if (before === want) return want;
  try {
    try { await ask(eth, 'wallet_switchEthereumChain', [{ chainId: hex }]); }
    catch (e: any) {
      const c = walletCode(e);
      const unknown = c === 4902 || (c === -32603 && /unrecognized|unknown chain|not.*added/i.test(String(e?.message ?? e?.data?.originalError?.message ?? '')));
      if (!unknown || !NETS[want]) throw e;
      await ask(eth, 'wallet_addEthereumChain', [{ chainId: hex, chainName: NETS[want].name.replace(/ \(.*\)$/, ''), nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: [NETS[want].rpc], blockExplorerUrls: [NETS[want].explorer] }]);
      if (await walletChainId(eth) !== want) await ask(eth, 'wallet_switchEthereumChain', [{ chainId: hex }]);
    }
  } catch (e: any) {
    if (e instanceof WalletError) throw e;
    if (isDeclined(e)) throw new WalletError(`The wallet stayed on ${netName(before)}. Nothing was sent. Tap again and accept the switch to ${name}, or switch in the wallet first.`, DECLINED);
    if (walletCode(e) === 4902) throw new WalletError(`The wallet does not know ${name} and did not add it. Add ${name} in the wallet, then tap again. Nothing was sent.`, 4902);
    throw plainWalletError(e, `The wallet did not switch to ${name}`);
  }
  const now = await walletChainId(eth);
  if (now !== want) throw new WalletError(`Your wallet is still on ${netName(now)}, not ${name}. Nothing was sent. Switch to ${name} in the wallet, then tap again.`);
  return now;
}

/** Between two transactions of one flow: the wallet must still be on the same account and network. `done` says what
 *  was already sent, for the sentence. Reads only (eth_accounts, eth_chainId); throws a plain WalletError. */
export async function stillSame(eth: Eth, owner: string, chainId: number, done: string): Promise<void> {
  const a = first(await ask(eth, 'eth_accounts').catch(() => undefined));
  if (a && a.toLowerCase() !== owner.toLowerCase()) throw new WalletError(`The wallet switched to account ${a.slice(0, 6)}…${a.slice(-4)} during this. ${done} Switch back to ${owner.slice(0, 6)}…${owner.slice(-4)} in the wallet, then tap again.`);
  const c = await walletChainId(eth);
  if (c !== chainId) throw new WalletError(`The wallet moved to ${netName(c)} during this. ${done} Switch back to ${netName(chainId)} in the wallet, then tap again.`);
}
const first = (a: unknown): string | undefined => Array.isArray(a) && typeof a[0] === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a[0]) ? a[0] : undefined;

/** Asks the wallet once more for its account permission, then reads the account it now gives. */
async function permitAgain(eth: Eth): Promise<string> {
  try { await ask(eth, 'wallet_requestPermissions', [{ eth_accounts: {} }]); }
  catch (e) { if (walletCode(e) === 4200 || walletCode(e) === -32601) { /* no such method: eth_requestAccounts asks */ } else throw e; }
  const a = first(await ask(eth, 'eth_accounts').catch(() => [])) ?? first(await ask(eth, 'eth_requestAccounts'));
  if (!a) throw new WalletError('The wallet gave no account. Open the wallet, unlock it and connect this site, then try again.');
  return a;
}

/** The wallet's current account; one permission prompt more if the wallet says 4100. Errors are plain. */
export async function walletAccount(eth: Eth): Promise<string> {
  try {
    let a: string | undefined;
    try { a = first(await ask(eth, 'eth_requestAccounts')); }
    catch (e) { if (walletCode(e) !== NOT_AUTHORIZED) throw e; return await permitAgain(eth); }
    if (!a) throw new WalletError('The wallet gave no account. Open the wallet, unlock it and connect this site, then try again.');
    return a;
  } catch (e) { throw plainWalletError(e, 'The wallet did not give an account'); }
}

const hexOf = (s: string) => '0x' + Array.from(new TextEncoder().encode(s), (b) => b.toString(16).padStart(2, '0')).join('');

/** personal_sign of a text message. On 4100: one permission prompt, read the account again, one more try.
 *  `want`: the account that must sign (lower case compare); a different one stops before anything is signed. */
export async function walletPersonalSign(eth: Eth, message: string, opts: { want?: string; wrong?: (have: string) => string } = {}): Promise<{ address: string; sig: string }> {
  const check = (a: string) => {
    if (opts.want && a.toLowerCase() !== opts.want.toLowerCase()) throw new WalletError(opts.wrong?.(a.toLowerCase()) ?? `The wallet now uses ${a}, not ${opts.want}. Switch accounts in the wallet, then try again.`);
  };
  try {
    let address = await walletAccount(eth);
    check(address);
    const hex = hexOf(message);
    let sig: unknown;
    try { sig = await ask(eth, 'personal_sign', [hex, address], 2 * walletWaitMs()); }
    catch (e) {
      if (walletCode(e) !== NOT_AUTHORIZED) throw e;
      address = await permitAgain(eth);
      check(address);
      sig = await ask(eth, 'personal_sign', [hex, address], 2 * walletWaitMs()); // the one retry; a second 4100 ends here
    }
    if (typeof sig !== 'string' || !/^0x[0-9a-fA-F]+$/.test(sig)) throw new WalletError('The wallet gave no signature. Try again.');
    return { address, sig };
  } catch (e) { throw plainWalletError(e, 'The wallet could not sign'); }
}

/** For flows that send a transaction: on 4100 ask for the permission again (no retry of the transaction) and say
 *  what to do next. Returns the plain error to show. */
export async function afterTxError(eth: Eth | undefined, e: any, what = 'The wallet could not do this'): Promise<Error> {
  if (eth && walletCode(e) === NOT_AUTHORIZED) {
    try { await permitAgain(eth); return new WalletError('The wallet now allows this site. Nothing was sent. Tap again to continue.', NOT_AUTHORIZED); }
    catch (x) { return plainWalletError(x, what); }
  }
  return plainWalletError(e, what);
}
