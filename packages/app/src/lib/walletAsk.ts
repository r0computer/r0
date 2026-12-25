// FIX-wallet4100: one place that talks to a browser wallet (EIP-1193) for accounts and message signatures, and turns
// wallet errors into plain sentences. Some wallets (MetaMask's in-app browser on iOS) answer eth_requestAccounts with
// an account and then refuse personal_sign for it with 4100 "not authorized". Then r0 asks once for the account
// permission again (wallet_requestPermissions), reads eth_accounts again and retries the signature once. Never a loop,
// and never a transaction: for those the user taps again after the permission prompt.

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

async function ask(eth: Eth, method: string, params?: unknown[]): Promise<any> {
  try { return await eth.request(params ? { method, params } : { method }); }
  catch (e: any) { if (e && typeof e === 'object' && walletCode(e) === undefined) try { e.walletRaw = true; } catch { /* frozen */ } throw e; }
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
    try { sig = await ask(eth, 'personal_sign', [hex, address]); }
    catch (e) {
      if (walletCode(e) !== NOT_AUTHORIZED) throw e;
      address = await permitAgain(eth);
      check(address);
      sig = await ask(eth, 'personal_sign', [hex, address]); // the one retry; a second 4100 ends here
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
