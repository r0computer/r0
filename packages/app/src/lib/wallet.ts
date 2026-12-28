// P4: the payment wallet that buys credits (test USDC on Base Sepolia, through x402). Two kinds:
//  - local:   created in this browser (or imported under Advanced). Its private key is kept only inside the encrypted
//             vault, so it is locked by the same passkey, wallet signature or device key as the chat history. It is
//             not in backups or sync: the user exports it under Advanced.
//  - browser: a browser wallet the user connected (an extension or in-app browser wallet); r0 keeps only its address.
// Credits themselves are blinded tokens: r0 cannot link a payment to the chats it pays for (see credits.ts).
import * as vault from './vault.ts';
import { relayRpc, relayTransport } from './chainRelay.ts';
import { loadConfig } from './api.ts';
import { connectBaseAccount, signWithBaseAccount } from './baseAccount.ts'; // not loaded on demand: Safari opens a window only while the click is fresh
import { walletAccount, ensureChain, WalletError } from './walletAsk.ts';
import { browserEth } from './browserWallet.ts';

export type PayWallet =
  | { kind: 'local'; key: `0x${string}`; address: `0x${string}`; createdAt: string; imported?: boolean; exportedAt?: string;
      /** P4c: the key was derived from a 12-word recovery phrase (BIP-39, path m/44'/60'/0'/0/0). The phrase itself is
       *  never stored: it is shown once at creation. */
      fromPhrase?: boolean; backup?: 'phrase' | 'key' }
  /** X6: `via: 'base'` is Coinbase Wallet's web account (lib/baseAccount.ts), confirmed in its own window. */
  | { kind: 'browser'; address: `0x${string}`; connectedAt: string; via?: 'base' }
  /** P4d: a smart account on Base Sepolia (Coinbase Smart Wallet contracts v1.1, through viem) whose only owner is a
   *  passkey (P-256) on this device. r0 keeps the passkey's id and public key; the private key never leaves the
   *  authenticator. Its address is counterfactual: the contract is deployed only with its first transaction. */
  | { kind: 'smart'; address: `0x${string}`; credentialId: string; publicKey: `0x${string}`; createdAt: string };

const REC = 'pay-wallet';
/** Base Sepolia test USDC (Circle). Read-only balance lookups go to the public Base Sepolia RPC. */
export const USDC_BASE_SEPOLIA = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
/** W3: Base Sepolia reads go through r0's relay (lib/chainRelay.ts); no RPC origin is allowed by the page's policy. */
type Rpc = (method: string, params?: unknown[]) => Promise<unknown>;
const sepoliaRpc = (): Rpc => relayRpc(() => loadConfig(), 'base-sepolia');

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const KEY = /^0x[0-9a-fA-F]{64}$/;

export function validWallet(w: any): w is PayWallet {
  if (!w || typeof w !== 'object' || !ADDR.test(w.address)) return false;
  if (w.kind === 'local') return KEY.test(w.key) && typeof w.createdAt === 'string';
  if (w.kind === 'smart') return typeof w.credentialId === 'string' && w.credentialId.length > 0 && /^0x[0-9a-fA-F]{128,130}$/.test(w.publicKey) && typeof w.createdAt === 'string';
  return w.kind === 'browser' && typeof w.connectedAt === 'string' && (w.via === undefined || w.via === 'base');
}

export async function getWallet(): Promise<PayWallet | undefined> {
  const w = await vault.get<PayWallet>(REC);
  return validWallet(w) ? w : undefined;
}
export async function forgetWallet(): Promise<void> { await vault.del(REC); }

/** Normalises a pasted private key: optional 0x, 64 hex digits, inside the secp256k1 range. Throws a plain sentence. */
export function parseKey(text: string): `0x${string}` {
  // NIGHT-2q: keys as they are pasted from a password manager, a note or a terminal: invisible characters, quotes,
  // a "Private key:" label, a line break where the text wrapped. An address or an encrypted keystore file is named.
  let raw = String(text ?? '').replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, '').trim();
  if (/^\{[\s\S]*"(crypto|Crypto)"[\s\S]*"ciphertext"/.test(raw)) throw new Error('This is an encrypted keystore file (JSON), not a plain key. r0 does not take your keystore password: export the plain private key from the wallet that made it, or use its recovery phrase.');
  raw = raw.replace(/^(private[ _-]?key|key)\s*[:=]\s*/i, '').replace(/^(["'`])([\s\S]*)\1$/, '$2').trim();
  if (/^(0x)?[0-9a-fA-F\s]+$/i.test(raw)) raw = raw.replace(/\s+/g, '');
  const t = raw.replace(/^0x/i, '');
  if (/^[0-9a-fA-F]{40}$/.test(t)) throw new Error('This is a wallet address (40 characters after 0x), not its private key (64). To pay from a wallet you only know by address, connect it with "Connect browser wallet" instead.');
  if (!/^[0-9a-fA-F]{64}$/.test(t)) throw new Error('Paste a private key (64 hexadecimal characters, optionally starting with 0x) or a recovery phrase of 12 to 24 words.');
  const n = BigInt('0x' + t);
  const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  if (n === 0n || n >= N) throw new Error('This is not a valid private key.');
  return `0x${t.toLowerCase()}`;
}

async function addressOf(key: `0x${string}`): Promise<`0x${string}`> {
  const { privateKeyToAccount } = await import('viem/accounts');
  return privateKeyToAccount(key).address;
}

/** Normalises a typed recovery phrase: lower case, single spaces. */
// NIGHT-2n: phrases as people write them down: numbered ("1. apple 2) banana", "3:cherry"), with commas or on several
// lines. The numbers and separators go; the words stay in their order.
export function normPhrase(text: string): string {
  return text.trim().toLowerCase().replace(/[,;|]/g, ' ').split(/\s+/).map((w) => w.replace(/^\d{1,2}[.):-]?(?=[a-z]|$)/, '')).filter(Boolean).join(' ');
}
export function looksLikePhrase(text: string): boolean { return /^[a-z]+( [a-z]+){11,23}$/.test(normPhrase(text)); }

/** Derives the account key of a BIP-39 phrase (first account of the standard Ethereum path). Throws a plain sentence. */
export async function keyFromPhrase(text: string): Promise<`0x${string}`> {
  const phrase = normPhrase(text);
  const n = phrase.split(' ').length;
  const [{ validateMnemonic }, { english, mnemonicToAccount }] = await Promise.all([import('@scure/bip39'), import('viem/accounts')]);
  if (![12, 15, 18, 21, 24].includes(n)) throw new Error('A recovery phrase has 12, 15, 18, 21 or 24 words.');
  // NIGHT-2n: name the words that are not in the list (a typo), by position; all known but still wrong: order or a word
  const unknown = phrase.split(' ').map((w, i) => ({ w, i })).filter((x) => !english.includes(x.w));
  if (unknown.length) throw new Error(unknown.length === 1 ? `Word ${unknown[0].i + 1} ("${unknown[0].w.slice(0, 20)}") is not a recovery-phrase word: check its spelling.` : `Words ${unknown.slice(0, 6).map((x) => x.i + 1).join(', ')}${unknown.length > 6 ? ' and more' : ''} are not recovery-phrase words: check their spelling.`);
  if (!validateMnemonic(phrase, english)) throw new Error('Every word is a recovery-phrase word, but together they do not form a valid phrase: check the order, and that no word was swapped for another.');
  const hd = mnemonicToAccount(phrase).getHdKey();
  if (!hd.privateKey) throw new Error('This recovery phrase is not valid.');
  return `0x${Array.from(hd.privateKey, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** Creates a new wallet in this browser from a fresh 12-word recovery phrase. The key goes straight into the encrypted
 *  vault; the phrase is returned once for the user to write down and is not stored anywhere. */
export async function createWallet(): Promise<{ wallet: PayWallet; phrase: string }> {
  const { generateMnemonic, english } = await import('viem/accounts');
  const phrase = generateMnemonic(english);
  const key = await keyFromPhrase(phrase);
  const w: PayWallet = { kind: 'local', key, address: await addressOf(key), createdAt: new Date().toISOString(), fromPhrase: true };
  await vault.put(REC, w);
  return { wallet: w, phrase };
}

/** P4c: the backup check after creation asks for a few words of the phrase, by position (1-based, sorted). */
export function pickCheckPositions(words: number, count = 3, rnd: (n: number) => number = randomBelow): number[] {
  const out = new Set<number>();
  while (out.size < Math.min(count, words)) out.add(rnd(words) + 1);
  return [...out].sort((a, b) => a - b);
}
function randomBelow(n: number): number {
  const lim = Math.floor(0x100000000 / n) * n, b = new Uint32Array(1);
  do crypto.getRandomValues(b); while (b[0] >= lim);
  return b[0] % n;
}
/** True when every asked position holds the right word (case and surrounding spaces ignored). */
export function checkWords(phrase: string, answers: Record<number, string>): boolean {
  const w = normPhrase(phrase).split(' ');
  const ks = Object.keys(answers);
  return ks.length > 0 && ks.every((k) => { const i = Number(k); return Number.isInteger(i) && i >= 1 && i <= w.length && normPhrase(answers[i] ?? '') === w[i - 1]; });
}

/** Advanced: imports a private key or a recovery phrase (test network only). */
export async function importWallet(text: string): Promise<PayWallet> {
  const phrase = looksLikePhrase(text);
  const key = phrase ? await keyFromPhrase(text) : parseKey(text);
  const w: PayWallet = { kind: 'local', key, address: await addressOf(key), createdAt: new Date().toISOString(), imported: true,
    ...(phrase ? { fromPhrase: true, backup: 'phrase' as const, exportedAt: new Date().toISOString() } : {}) };
  await vault.put(REC, w);
  return w;
}

/** Smart-account factory (v1.1) on Base Sepolia, read once to learn the account's address. */
export const SMART_FACTORY = '0xba5ed110efdba3d005bfc882d75358acbbb85842';

async function smartAccount(credential: { id: string; publicKey: `0x${string}` }) {
  const [{ createPublicClient }, { baseSepolia }, aa] = await Promise.all([import('viem'), import('viem/chains'), import('viem/account-abstraction')]);
  const client = createPublicClient({ chain: baseSepolia, transport: await relayTransport(() => loadConfig(), 'base-sepolia') });
  const owner = aa.toWebAuthnAccount({ credential });
  return aa.toCoinbaseSmartAccount({ client, owners: [owner], version: '1.1' });
}

/** P4d: creates a passkey and the Base Sepolia smart account it owns. Asking the factory for the address is one public
 *  read, made through r0's relay (W3): the node sees r0's server, not this device's IP. */
export async function createPasskeyAccount(): Promise<PayWallet> {
  const { createWebAuthnCredential } = await import('viem/account-abstraction');
  const cred = await createWebAuthnCredential({ name: 'r0 payment account' }).catch((e: any) => {
    throw new Error(e?.name === 'NotAllowedError' || /NotAllowed|not allowed|cancel/i.test(String(e?.message ?? e)) ? 'The passkey prompt was closed or timed out. Nothing was created.' : `The passkey could not be created: ${e?.shortMessage ?? e?.message ?? e}`);
  });
  const sa = await smartAccount({ id: cred.id, publicKey: cred.publicKey });
  const address = await sa.getAddress();
  if (!ADDR.test(address)) throw new Error('The Base Sepolia network did not give an account address. Try again later.');
  const w: PayWallet = { kind: 'smart', address, credentialId: cred.id, publicKey: cred.publicKey, createdAt: new Date().toISOString() };
  await vault.put(REC, w);
  return w;
}
export const SMART_PAY_OFF = 'This r0 server cannot take payments from a passkey account right now. Create a wallet in Account to pay.';

/** Connects the browser's wallet (asks it for an account). */
export async function connectWallet(): Promise<PayWallet> {
  const eth = browserEth();
  if (!eth) throw new Error('No browser wallet found on this device. Create a wallet here instead.');
  const address = await walletAccount(eth) as `0x${string}`; // FIX-wallet4100: plain errors, one permission prompt more on 4100
  const w: PayWallet = { kind: 'browser', address, connectedAt: new Date().toISOString() };
  await vault.put(REC, w);
  return w;
}

/** X6: true inside Coinbase Wallet's own in-app browser, which hands the page its wallet like any browser wallet. */
export function inCoinbaseWallet(): boolean { return browserEth()?.isCoinbaseBrowser === true; }

/** X6: connects Coinbase Wallet's web account in its own window. Call it directly from a click. */
export async function connectBase(): Promise<PayWallet> {
  const w: PayWallet = { kind: 'browser', via: 'base', address: await connectBaseAccount(), connectedAt: new Date().toISOString() };
  await vault.put(REC, w);
  return w;
}

/** Notes that the user backed the wallet up: wrote down the phrase and passed the check, or saw the key under Advanced
 *  (the Account screen then stops warning about a backup). */
export async function markExported(how: 'phrase' | 'key' = 'key'): Promise<void> {
  const w = await getWallet();
  if (w?.kind === 'local') await vault.put(REC, { ...w, exportedAt: new Date().toISOString(), backup: w.backup === 'phrase' ? 'phrase' : how });
}

/** ABI-encodes balanceOf(address) (selector 0x70a08231). */
export function balanceOfCall(address: string): string {
  if (!ADDR.test(address)) throw new Error('bad address');
  return '0x70a08231' + address.slice(2).toLowerCase().padStart(64, '0');
}
/** Formats a 6-decimal USDC amount. */
export function formatUsdc(raw: bigint): string {
  const whole = raw / 1_000_000n, frac = (raw % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac.slice(0, 2).padEnd(2, '0')}` : `${whole}.00`;
}

/** Test USDC balance, read on request through r0's relay (W3): the public node sees r0's server, not this device's IP;
 *  the relay sees the IP but not the address. */
export async function usdcBalance(address: string, rpc: Rpc = sepoliaRpc()): Promise<string> {
  const data = balanceOfCall(address);
  let res: unknown;
  try { res = await rpc('eth_call', [{ to: USDC_BASE_SEPOLIA, data }, 'latest']); } catch { throw new Error('Could not read the balance right now.'); }
  if (typeof res !== 'string' || !/^0x[0-9a-fA-F]*$/.test(res)) throw new Error('Could not read the balance right now.');
  return formatUsdc(BigInt(res === '0x' ? 0 : res));
}

/** MAIN2-c: real USDC on Base is paid only from a wallet app the user controls (an injected browser wallet). A key kept in
 *  this browser (local wallet, passkey account) holds test money only, and Coinbase Wallet's web account is not offered
 *  for mainnet payments yet. Pure, for the buy path and the Credits screen. */
export function mainnetPayRefusal(w: PayWallet | undefined): string | undefined {
  if (!w) return undefined; // a browser wallet is connected on the spot
  if (w.kind === 'browser' && w.via !== 'base') return undefined;
  return 'Credits bought with real USDC on Base are paid only from a wallet app you control (a browser wallet such as MetaMask, Rabby or the Coinbase Wallet app). Wallets kept on this device and passkey accounts are for test money only. Connect a browser wallet in Account. Nothing was paid.';
}

/** NIGHT-2ae: a phone wallet asked to sign a payment lets the user switch accounts on the same screen; it then signs
 *  with the other account and the payment service refuses with a code word (invalid_exact_evm_signature). The signature
 *  is checked here first: a plain 65-byte signature that recovers to another address is stopped before anything is
 *  sent. A contract account (smart wallet, delegated account) signs in its own way, so an address with code, a longer
 *  signature or a failed recovery is let through as before. Returns the sentence to show, or undefined. */
export async function otherSigner(m: any, signature: string, address: string, hasCode: () => Promise<boolean>): Promise<string | undefined> {
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) return undefined;
  const { recoverTypedDataAddress } = await import('viem');
  const got = await recoverTypedDataAddress({ ...m, signature } as any).catch(() => undefined);
  if (!got || got.toLowerCase() === address.toLowerCase()) return undefined;
  if (await hasCode().catch(() => true)) return undefined;
  return `Your wallet signed with another account (${got}), not ${address}. Switch the wallet back to ${address}, or tap "Use" for the other account in Account, then buy again. Nothing was paid.`;
}
/** Signs with a browser wallet and stops a signature from another account (otherSigner). */
function checkedSign(wc: any, address: `0x${string}`): (m: any) => Promise<`0x${string}`> {
  return async (m: any) => {
    const sig = await wc.signTypedData({ ...m, account: address });
    const no = await otherSigner(m, sig, address, async () => { const code = await wc.getCode({ address }); return !!code && code !== '0x'; });
    if (no) throw new WalletError(no);
    return sig;
  };
}

/** The signer x402 needs (address, EIP-712 typed-data signing, contract reads) for the chosen wallet. `net` 'main'
 *  (MAIN2-c, off): Base mainnet, browser wallets only (mainnetPayRefusal). */
export async function x402Signer(w: PayWallet, net: 'test' | 'main' = 'test'): Promise<{ address: `0x${string}`; signTypedData: (m: any) => Promise<`0x${string}`>; readContract: (a: any) => Promise<unknown> }> {
  const { createWalletClient, custom, publicActions } = await import('viem');
  const { baseSepolia, base } = await import('viem/chains');
  if (net === 'main') {
    const no = mainnetPayRefusal(w);
    if (no || w.kind !== 'browser') throw new Error(no);
    const eth = browserEth();
    if (!eth) throw new Error('The connected browser wallet is not available in this browser. Open r0 in your wallet app or connect it again in Account. Nothing was paid.');
    const address = await walletAccount(eth) as `0x${string}`;
    if (address.toLowerCase() !== w.address.toLowerCase()) throw new Error(`Switch your browser wallet to ${w.address}, or tap "Use" for the new account in Account. Nothing was paid.`);
    await ensureChain(eth, 8453); // plain sentence on every refusal; the payment is never signed on another network
    // the wallet's own node reads the token (no RPC origin is allowed by the page's policy)
    const wc = createWalletClient({ account: address, chain: base, transport: custom(eth) }).extend(publicActions);
    return { address, signTypedData: checkedSign(wc, address), readContract: (a: any) => wc.readContract(a) };
  }
  if (w.kind === 'smart') {
    // P4e: the passkey signs (one prompt per payment). Before the first payment the account is not deployed yet, so the
    // signature carries the factory call (ERC-6492) and r0's server deploys the account when it settles (no ETH needed).
    const sa = await smartAccount({ id: w.credentialId, publicKey: w.publicKey });
    if ((await sa.getAddress()).toLowerCase() !== w.address.toLowerCase()) throw new Error('This passkey account does not match its saved address. Remove it in Account and create it again.');
    const { createPublicClient } = await import('viem');
    const pc = createPublicClient({ chain: baseSepolia, transport: await relayTransport(() => loadConfig(), 'base-sepolia') });
    return { address: w.address, signTypedData: (m: any) => sa.signTypedData(m), readContract: (a: any) => pc.readContract(a) };
  }
  if (w.kind === 'local') {
    const { privateKeyToAccount } = await import('viem/accounts');
    const account = privateKeyToAccount(w.key);
    const wc = createWalletClient({ account, chain: baseSepolia, transport: await relayTransport(() => loadConfig(), 'base-sepolia') }).extend(publicActions);
    return { address: account.address, signTypedData: (m: any) => account.signTypedData(m), readContract: (a: any) => wc.readContract(a) };
  }
  if (w.via === 'base') {
    const { createPublicClient } = await import('viem');
    const pc = createPublicClient({ chain: baseSepolia, transport: await relayTransport(() => loadConfig(), 'base-sepolia') });
    // viem's wallet client writes the typed data (network and contract included), as for every other wallet.
    const wc = createWalletClient({ account: w.address, chain: baseSepolia, transport: custom({ request: async ({ method, params }: any) => {
      if (method !== 'eth_signTypedData_v4') throw new Error(`r0 does not send ${method} to this wallet.`);
      return signWithBaseAccount(params[0], params[1]);
    } }, { retryCount: 0 }) });
    return { address: w.address, signTypedData: (m: any) => wc.signTypedData({ ...m, account: w.address }), readContract: (a: any) => pc.readContract(a) };
  }
  const eth = browserEth();
  if (!eth) throw new Error('The connected browser wallet is not available in this browser. Connect it again or create a wallet in Account.');
  const address = await walletAccount(eth) as `0x${string}`;
  if (String(address).toLowerCase() !== w.address.toLowerCase()) throw new Error(`Switch your browser wallet to ${w.address}, or tap "Use" for the new account in Account.`);
  // NIGHT-2i: was a bare switch with every refusal swallowed, so a wallet on another network (or one that did not know
  // Base Sepolia) was asked to sign anyway and answered with its own raw chain-id error. Now as for mainnet: switch, add
  // the network if the wallet does not know it, and a plain sentence on every refusal; never signed on another network.
  await ensureChain(eth, 84532);
  const wc = createWalletClient({ account: address, chain: baseSepolia, transport: custom(eth) }).extend(publicActions);
  return { address, signTypedData: checkedSign(wc, address), readContract: (a: any) => wc.readContract(a) };
}
