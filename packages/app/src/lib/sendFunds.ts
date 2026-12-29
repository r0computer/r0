// W-suite B2: send ETH or USDC on Base to an address-book entry, a Basename/ENS name or a full address, signed in the
// user's own wallet. Off until the owner writes TRADE GO (the gateway publishes `walletActions` only then).
// Rules (W-rules, W-suite): the recipient and the amount come only from what the user typed or picked in this form,
// never from chat text, a model answer, a token or a web page; nothing here starts on its own. The full address is
// always shown; a name is resolved on chain through r0's relay (forward record, plus whether the address names itself
// back); an address that looks like a saved one but is another (address poisoning) is blocked, not just flagged.
// Before the wallet is asked: the wallet is put on Base, the balance must cover the amount, the value must be within the
// launch limit (priced by Chainlink's feed on Base), and the send is run once on a copy of the latest state. r0 never
// signs and never holds funds.
import { encodeFunctionData, decodeFunctionResult, namehash, parseAbi } from 'viem';
import { parseAddress, type Reader } from './walletInsight.ts';
import { NETS } from './swap.ts';
import { latinDigits } from './digits.ts';
import { pastedAddress } from './pastedAddress.ts';
import { REGISTRY, NAME_RE, lookupNames } from './names.ts';
import { imitates } from './addressBook.ts';
import { REPLACED_NOTE, slowNote, watchTx } from './txWatch.ts';
import { noteAsked } from './openTrade.ts';
import { type Eth, WalletError, walletAccount, ensureChain, stillSame, stillWaiting, TX_WAIT_NOTE, isDeclined, walletCode, afterTxError, txHashOf, NO_HASH, txRefusal } from './walletAsk.ts';

export const CHAIN_ID = 8453;
export const ASSETS = {
  ETH: { symbol: 'ETH', decimals: 18, native: true, address: undefined },
  USDC: { symbol: 'USDC', decimals: 6, native: false, address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' as `0x${string}` },
} as const;
export type Asset = keyof typeof ASSETS;
/** Launch limit per send, in USD (as for swaps at TRADE GO). */
export const MAX_USD = 100;
/** ETH kept back for the network fee when the whole balance is asked for. */
const FEE_RESERVE = 50_000_000_000_000n; // 0.00005 ETH, far above a Base transfer's fee today
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const ERC20 = parseAbi(['function transfer(address to, uint256 amount) returns (bool)', 'function balanceOf(address) view returns (uint256)']);
const REG = parseAbi(['function resolver(bytes32 node) view returns (address)']);
const RES = parseAbi(['function addr(bytes32 node) view returns (address)']);
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const pad32 = (h: string) => '0x' + h.replace(/^0x/, '').toLowerCase().padStart(64, '0');
const lc = (a: string) => a.toLowerCase();

/** Strict decimal amount typed by the user: digits, one dot, at most `decimals` places, above zero.
 *  NIGHT-2r: phone decimal keypads in many regions have only a comma key, so one comma with no dot is the decimal
 *  mark ("0,5" is 0.5); "1,000" could be a thousand or one, so it is asked about instead of guessed. ".5" and "5." are
 *  read as 0.5 and 5. The review step shows the amount back with a dot before anything is sent. */
export function parseAmount(text: string, decimals: number): bigint {
  let s = latinDigits(text).trim();
  if (/^\d*,\d*$/.test(s) && /\d/.test(s)) {
    const [a, b] = s.split(',');
    if (/^[1-9]\d{0,2}$/.test(a) && /^\d{3}$/.test(b)) throw new Error(`Is ${s} meant as ${a}${b} or as ${a}.${b}? Type it without the comma (${a}${b}) or with a dot (${a}.${b}).`);
    s = `${a}.${b}`;
  }
  if (/^\.\d/.test(s)) s = '0' + s;
  if (/^\d+\.$/.test(s)) s = s.slice(0, -1);
  if (!/^\d{1,12}(\.\d+)?$/.test(s)) throw new Error('Type the amount as a number, for example 12.5 or 12,5 (no thousands separators, no letters).');
  const [w, f = ''] = s.split('.');
  if (f.length > decimals) throw new Error(`At most ${decimals} digits after the decimal mark.`);
  const v = BigInt(w) * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0');
  if (v <= 0n) throw new Error('The amount must be above zero.');
  return v;
}
export function formatAmount(v: bigint, decimals: number): string {
  const w = v / 10n ** BigInt(decimals), f = (v % 10n ** BigInt(decimals)).toString().padStart(decimals, '0').replace(/0+$/, '');
  return f ? `${w}.${f}` : `${w}`;
}
/** The address in groups of four, so the user can compare it with what the recipient gave them. */
export const grouped = (a: string) => '0x ' + a.slice(2).match(/.{1,4}/g)!.join(' ');

export interface Recipient {
  address: string; how: 'book' | 'name' | 'address';
  /** the user's own label for it, when saved */ label?: string;
  /** the name typed (resolved forward on its chain) */ name?: string;
  /** the address's own primary name points back to the same name */ bothWays?: boolean;
  /** a verified name the address has (for a pasted address) */ knownName?: string;
  /** stops the send */ block?: string;
  /** shown on the card */ notes: string[];
}

/** Forward record of a name: Basenames (*.base.eth) on Base, other .eth names on Ethereum (ENS). Offchain resolvers
 *  are not followed. undefined: no record (or it could not be read). */
export async function forwardName(read: Reader, name: string): Promise<string | undefined> {
  const chain = name.endsWith('.base.eth') ? 'base' : 'ethereum';
  const node = namehash(name), { registry } = REGISTRY[chain];
  const dec = (abi: any, fn: string, r?: { result?: unknown }) => { try { return typeof r?.result === 'string' && r.result.length > 2 ? decodeFunctionResult({ abi, functionName: fn, data: r.result as `0x${string}` }) as string : undefined; } catch { return undefined; } };
  const [r1] = await read(chain, [{ method: 'eth_call', params: [{ to: registry, data: encodeFunctionData({ abi: REG, functionName: 'resolver', args: [node] }) }, 'latest'] }]);
  const res = dec(REG, 'resolver', r1);
  if (!res || /^0x0{40}$/i.test(res)) return undefined;
  const [r2] = await read(chain, [{ method: 'eth_call', params: [{ to: res, data: encodeFunctionData({ abi: RES, functionName: 'addr', args: [node] }) }, 'latest'] }]);
  const a = dec(RES, 'addr', r2);
  return a && ADDR.test(a) && !/^0x0{40}$/i.test(a) ? a : undefined;
}

/** Turns what the user typed (or the entry they picked) into one recipient, with every note the card must show. */
export async function resolveRecipient(read: Reader, input: string, book: { address: string; label: string }[], pickedId?: { address: string; label: string }): Promise<Recipient> {
  const notes: string[] = [];
  let r: Recipient;
  let typed: string; // NIGHT-2o: invisible characters, ethereum: links, explorer pages
  try { typed = pastedAddress(input); } catch (e: any) { throw new Error(`${e.message} Nothing was sent.`); }
  if (pickedId) r = { address: pickedId.address, how: 'book', label: pickedId.label, notes };
  else if (ADDR.test(typed)) {
    // NIGHT-2g: mixed case that does not match the EIP-55 checksum is a typo or a changed address
    // (a look-alike of a saved address is told as that below, the more useful reason)
    if (!imitates(typed, book)) await parseAddress(typed).catch((e) => { throw new Error(`${e.message} Check it with the recipient. Nothing was sent.`); });
    const own = book.find((e) => lc(e.address) === lc(typed));
    r = { address: typed, how: own ? 'book' : 'address', label: own?.label, notes };
    if (!own) notes.push('This address is not in your address book. Compare every character with what the recipient gave you, not only the start and the end.');
  } else if (NAME_RE.test(typed.toLowerCase())) {
    const name = typed.toLowerCase();
    const a = await forwardName(read, name);
    if (!a) throw new Error(`${name} has no address on ${name.endsWith('.base.eth') ? 'Base' : 'Ethereum'} that r0 can read (names served from a website are not followed). Nothing was sent.`);
    const own = book.find((e) => lc(e.address) === lc(a));
    r = { address: a, how: 'name', name, label: own?.label, notes };
    if (!own) notes.push(`The name ${name} points to this address today. Names can be changed by their owner; check the full address too.`);
  } else {
    // NIGHT-2s: a name with letters outside a-z, 0-9 and '-' (a Cyrillic "а" in vitаlik.eth, an emoji name) is not
    // followed: such a letter can look exactly like a Latin one, so the name could belong to someone else. Say which.
    const odd = /\.eth\s*$/i.test(typed) ? [...new Set([...typed.trim()].filter((c) => !/[a-z0-9.\s-]/i.test(c)))] : [];
    if (odd.length) throw new Error(`${typed.trim()} has ${odd.length === 1 ? 'a character' : 'characters'} r0 does not send to names with: ${odd.slice(0, 5).map((c) => `"${c}" (U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')})`).join(', ')}. Letters from other alphabets can look exactly like a-z, so the name may belong to someone else. Nothing was sent. Ask the recipient for their 0x address, or type the name in plain a-z, 0-9 and -.`);
    throw new Error('Type a full address (0x and 40 characters), a Basename (name.base.eth) or an ENS name (name.eth), or pick one from your address book.');
  }
  if (lc(r.address) === '0x' + '0'.repeat(40)) throw new Error('That is the zero address: anything sent there is lost. Nothing was sent.');
  if (r.how !== 'book') {
    const hit = imitates(r.address, book);
    if (hit) r.block = `${r.address} looks like your saved address "${hit.label}" but is a different one (yours is ${hit.address}). Scammers make look-alike addresses so a copied address goes to them. Not sent. Pick "${hit.label}" from your address book if you meant it.`;
  }
  // NIGHT-2g: a token's own contract takes a transfer and keeps it for good (the send even simulates fine); other
  // contracts (smart wallets, exchange deposit addresses) can be right, so they get a note
  const fixed = fixedContract(r.address);
  if (fixed && !r.block) r.block = `${r.address} is the ${fixed} contract itself, not a wallet: anything sent there is lost for good. Not sent. Ask the recipient for their own address.`;
  else if (!r.block) {
    const [c] = await read('base', [{ method: 'eth_getCode', params: [r.address, 'latest'] }]).catch(() => [] as { result?: unknown }[]);
    const code = typeof c?.result === 'string' ? c.result : undefined;
    if (code === undefined) notes.push('r0 could not check whether this address is a contract.');
    else if (code !== '0x' && !/^0xef0100[0-9a-f]{40}$/i.test(code)) notes.push('This address is a contract, not a plain wallet. Smart wallets and exchange deposit addresses can be contracts: send only if the recipient gave you exactly this address.');
    else if (code === '0x') {
      // NIGHT-2am: a smart wallet on Ethereum (a Safe, often what an ENS name points to) does not always exist at the
      // same address on Base; a transfer there can be lost for good (nothing on Base can move it). Said first.
      const [e] = await read('ethereum', [{ method: 'eth_getCode', params: [r.address, 'latest'] }]).catch(() => [] as { result?: unknown }[]);
      const onEth = typeof e?.result === 'string' ? e.result : undefined;
      if (onEth && onEth !== '0x' && !/^0xef0100[0-9a-f]{40}$/i.test(onEth)) notes.unshift(ETH_ONLY_CONTRACT);
    }
  }
  const names = await lookupNames(read, [r.address]).catch(() => ({} as Record<string, import('./names.ts').Name>));
  const n = names[lc(r.address)];
  if (r.name) { r.bothWays = n?.name === r.name; if (!r.bothWays) notes.push(`This address does not name itself ${r.name} back, which is common, but means only the name's own record vouches for it.`); }
  else if (n) r.knownName = n.name;
  return r;
}

/** NIGHT-2am: the address is a contract (a smart wallet such as a Safe) on Ethereum and nothing on Base. */
export const ETH_ONLY_CONTRACT = 'Careful: this address is a smart wallet (a contract, such as a Safe) on Ethereum, but there is no wallet at this address on Base yet. A smart wallet on Ethereum does not always exist at the same address on Base, and what is sent there may be lost for good. Send only if the recipient confirms that this address receives on Base.';

/** NIGHT-2g: contracts r0 itself knows on Base (the listed tokens and the swap contracts), by address. */
export function fixedContract(a: string): string | undefined {
  const b = NETS.base;
  for (const t of Object.values(b.tokens)) if (lc(t.address) === lc(a)) return `${t.native ? 'WETH' : t.symbol} token`;
  if (lc(b.router) === lc(a)) return 'Uniswap router';
  if (lc(b.quoter) === lc(a)) return 'Uniswap quoter';
  return undefined;
}

export interface SendTx { to: string; data: `0x${string}`; value: bigint }
/** The one transaction: plain ETH to the recipient, or USDC.transfer(recipient, amount). */
export function sendTx(asset: Asset, to: string, amount: bigint): SendTx {
  if (!ADDR.test(to)) throw new Error('No valid recipient. Nothing was sent.');
  if (amount <= 0n) throw new Error('The amount must be above zero.');
  const A = ASSETS[asset];
  return A.native ? { to, data: '0x', value: amount } : { to: A.address!, data: encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [to as `0x${string}`, amount] }), value: 0n };
}

type ChainRead = (calls: { method: string; params: unknown[] }[]) => Promise<{ result?: unknown; error?: string }[]>;
const onBase = (read: Reader): ChainRead => (calls) => read('base', calls);

/** Balance of the asset on Base, or undefined when unreadable. */
export async function balanceOf(read: Reader, asset: Asset, owner: string): Promise<bigint | undefined> {
  const A = ASSETS[asset];
  const [r] = await onBase(read)([A.native ? { method: 'eth_getBalance', params: [owner, 'latest'] } : { method: 'eth_call', params: [{ to: A.address, data: '0x70a08231' + pad32(owner).slice(2) }, 'latest'] }]);
  return typeof r?.result === 'string' && /^0x[0-9a-fA-F]{1,64}$/.test(r.result) ? BigInt(r.result) : undefined;
}

/** USD value from Chainlink's feed on Base; undefined when the feed cannot be read or is stale. */
export async function usdValue(read: Reader, asset: Asset, amount: bigint): Promise<number | undefined> {
  const { feedPrices } = await import('./priceCheck.ts');
  const p = (await feedPrices(read as any, [asset]).catch(() => ({} as Record<string, number>)))[asset];
  return p === undefined ? undefined : Number(formatAmount(amount, ASSETS[asset].decimals)) * p;
}

/** The send once on a copy of the latest state from the sender. USDC must emit Transfer(from, to, amount) from the USDC
 *  contract; ETH must succeed. */
export async function simulateSend(read: Reader, asset: Asset, from: string, to: string, amount: bigint): Promise<{ ok: true } | { ok: false; why: string }> {
  const t = sendTx(asset, to, amount);
  const [r] = await onBase(read)([{ method: 'eth_simulateV1', params: [{ blockStateCalls: [{ calls: [{ from, to: t.to, data: t.data, ...(t.value ? { value: '0x' + t.value.toString(16) } : {}) }] }], traceTransfers: true, validation: false }, 'latest'] }]);
  if (r?.error) return { ok: false, why: `the node could not run it (${String(r.error).slice(0, 80)})` };
  const call = (Array.isArray(r?.result) ? (r!.result as any[])[0] : undefined) as any; // calls of the one block (gateway trimSimulation)
  if (!call) return { ok: false, why: 'the node gave no result' };
  const reason = (e: unknown) => String(e && typeof e === 'object' ? (e as { message?: unknown }).message ?? JSON.stringify(e) : e).slice(0, 80);
  if (call.status !== '0x1') return { ok: false, why: `it would fail${call.error ? ` (${reason(call.error)})` : ''}` };
  if (ASSETS[asset].native) return { ok: true };
  const moved = (call.logs ?? []).some((l: any) => lc(String(l?.address)) === lc(ASSETS.USDC.address) && Array.isArray(l.topics) && lc(String(l.topics[0])) === TRANSFER_TOPIC
    && lc(String(l.topics[1])) === pad32(from) && lc(String(l.topics[2])) === pad32(to) && BigInt(l.data && l.data !== '0x' ? l.data : '0x0') === amount);
  return moved ? { ok: true } : { ok: false, why: `it would not move ${formatAmount(amount, 6)} USDC to that address` };
}

/** NIGHT-2z: sends made from this page, kept in memory only (never stored): a send that seemed to fail (the wallet was
 *  slow, the sheet was closed, "not confirmed after 10 minutes") was easily made a second time. The review card of
 *  another send to the same address in the next hour says so. */
export interface RecentSend { to: string; asset: Asset; amount: bigint; at: number; hash: string; state: SendResult['state']; arrived?: boolean }
const recent: RecentSend[] = [];
export const RECENT_MS = 60 * 60_000;
export function rememberSend(r: RecentSend): void { recent.push(r); while (recent.length > 20) recent.shift(); }
export function forgetSends(): void { recent.length = 0; }
/** The latest send to this address within the hour, as a sentence for the review card; '' when there is none. */
export function sentBefore(to: string, now = Date.now()): string {
  const r = [...recent].reverse().find((x) => lc(x.to) === lc(to) && now - x.at < RECENT_MS);
  if (!r) return '';
  const min = Math.max(1, Math.round((now - r.at) / 60_000));
  const what = `${formatAmount(r.amount, ASSETS[r.asset].decimals)} ${r.asset}`;
  const how = r.state === 'done' || (r.state === 'replaced' && r.arrived) ? 'and it arrived' : r.state === 'reverted' ? 'and it failed on Base (nothing was moved)' : r.state === 'replaced' && r.arrived === false ? 'and it was cancelled in the wallet (nothing was moved)' : 'and it was not confirmed yet when r0 stopped watching; it may still land';
  return `You already sent ${what} to this address ${min === 1 ? 'a minute' : `${min} minutes`} ago from this page, ${how} (transaction ${r.hash.slice(0, 10)}…). Sending now sends again; check your wallet's activity list first.`;
}

/** NIGHT-2y: "All" on the Send form. Typing a balance by hand is where digits get lost (0.04 for 0.4), and an ETH
 *  balance sent whole leaves nothing for the fee (the send then stops at the balance check). The amount is the whole
 *  balance, less FEE_RESERVE for ETH, and at most 99 USD's worth (r0's limit is 100 USD a send, and the price moves). */
export async function wholeAmount(read: Reader, asset: Asset, owner: string): Promise<{ amount: bigint; note: string }> {
  const A = ASSETS[asset];
  const bal = await balanceOf(read, asset, owner);
  if (bal === undefined) throw new Error(`Your ${A.symbol} balance on Base could not be read. Try again in a minute, or type the amount.`);
  const have = `${formatAmount(bal, A.decimals)} ${A.symbol}`;
  if (bal === 0n) throw new Error(`This wallet holds no ${A.symbol} on Base.`);
  let amount = A.native ? bal - FEE_RESERVE : bal;
  if (amount <= 0n) throw new Error(`This wallet holds ${have} on Base, not more than r0 keeps back for the network fee (${formatAmount(FEE_RESERVE, 18)} ETH).`);
  const usd = await usdValue(read, asset, amount);
  const cap = MAX_USD - 1;
  if (usd !== undefined && usd > cap) {
    // at most `cap` dollars, rounded down to 2 decimals (USDC) or 6 (ETH)
    const step = 10n ** BigInt(A.decimals - (A.native ? 6 : 2));
    amount = (amount * BigInt(Math.floor(cap * 1e6)) / BigInt(Math.round(usd * 1e6))) / step * step;
    return { amount, note: `Your whole balance is ${have}, about ${Math.round(usd)} USD; r0 sends at most ${MAX_USD} USD at a time, so the amount is set to ${formatAmount(amount, A.decimals)} ${A.symbol} (about ${cap} USD).` };
  }
  return { amount, note: A.native ? `Your whole balance, ${have}, less ${formatAmount(FEE_RESERVE, 18)} ETH kept for the network fee.` : `Your whole balance: ${have}.` };
}

/** NIGHT-2x: gas for one USDC transfer on Base with room to spare (a transfer uses about 40,000 to 65,000). */
export const USDC_SEND_GAS = 100_000n;
/** ETH the sender holds on Base and the fee a USDC send needs at today's gas price (1 wei when the price cannot be read,
 *  so only an empty balance stops it); undefined when the balance cannot be read. */
export async function ethForFee(read: Reader, from: string): Promise<{ have: bigint; need: bigint } | undefined> {
  const [b, g] = await onBase(read)([{ method: 'eth_getBalance', params: [from, 'latest'] }, { method: 'eth_gasPrice', params: [] }]);
  const hex = (r: { result?: unknown } | undefined) => typeof r?.result === 'string' && /^0x[0-9a-fA-F]{1,64}$/.test(r.result) ? BigInt(r.result) : undefined;
  const have = hex(b), price = hex(g);
  return have === undefined ? undefined : { have, need: price ? price * USDC_SEND_GAS : 1n };
}
export function feeShortText(f: { have: bigint; need: bigint }): string {
  const tail = 'Nothing was sent. Put a little ETH on Base in this wallet first (from an exchange or another wallet; 0.0001 ETH covers many sends today), then send again.';
  return f.have === 0n ? `Your wallet holds no ETH on Base, and the network fee for a USDC send is paid in ETH. ${tail}`
    : `Your wallet holds ${formatAmount(f.have, 18)} ETH on Base, less than the network fee for a USDC send (up to ${formatAmount(f.need, 18)} ETH at today's price). ${tail}`;
}

export type SendStep = 'checking' | 'sign' | 'mining';
export type SendResult =
  | { state: 'done' | 'reverted'; hash: string }
  | { state: 'unseen'; hash: string; known?: boolean }
  /** NIGHT-2e: the wallet sped it up or cancelled it; `arrived` from the recipient's balance (undefined: not readable) */
  | { state: 'replaced'; hash: string; arrived?: boolean };
export interface SendOpts { pollMs?: number; waitMs?: number; onStep?: (s: SendStep, note?: string) => void; open?: () => boolean; maxUsd?: number }

/** Runs the send the user reviewed. Every stop before the wallet is asked says "Nothing was sent". */
export async function sendFunds(eth: Eth, read: Reader, p: { asset: Asset; amount: bigint; to: Recipient }, o: SendOpts = {}): Promise<SendResult> {
  const step = o.onStep ?? (() => {});
  const A = ASSETS[p.asset], amt = `${formatAmount(p.amount, A.decimals)} ${A.symbol}`;
  if (p.to.block) throw new Error(p.to.block);
  const tx = sendTx(p.asset, p.to.address, p.amount);
  step('checking');
  let sent = false;
  try {
    const from = await walletAccount(eth);
    if (lc(from) === lc(p.to.address)) throw new WalletError('The recipient is the wallet itself. Nothing was sent.');
    await ensureChain(eth, CHAIN_ID);
    const usd = await usdValue(read, p.asset, p.amount);
    if (usd === undefined) throw new Error(`The ${A.symbol} price could not be read from Chainlink's feed on Base, so r0 cannot check the ${o.maxUsd ?? MAX_USD} USD limit. Nothing was sent. Try again in a minute.`);
    if (usd > (o.maxUsd ?? MAX_USD)) throw new Error(`${amt} is about ${Math.round(usd)} USD, above r0's limit of ${o.maxUsd ?? MAX_USD} USD per send. Nothing was sent. Send less, or use your wallet app directly.`);
    const bal = await balanceOf(read, p.asset, from);
    if (bal === undefined) throw new Error(`Your ${A.symbol} balance on Base could not be read. Nothing was sent. Try again in a minute.`);
    const need = A.native ? p.amount + FEE_RESERVE : p.amount;
    if (bal < need) throw new Error(`Your wallet holds ${formatAmount(bal, A.decimals)} ${A.symbol} on Base${A.native ? ', and the network fee is paid in ETH too' : ''}: not enough for ${amt}. Nothing was sent.`);
    // NIGHT-2x: a USDC send's network fee is paid in ETH. With no ETH on Base the wallet failed in its own words (or
    // showed a fee screen with no way on), after the address had been compared; now it is said before the wallet opens
    if (!A.native) {
      const f = await ethForFee(read, from).catch(() => undefined);
      if (f && f.have < f.need) throw new Error(feeShortText(f));
    }
    const sim = await simulateSend(read, p.asset, from, p.to.address, p.amount).catch((e) => ({ ok: false as const, why: String(e?.message ?? e).slice(0, 80) }));
    if (!sim.ok) throw new Error(`The send was tried on a copy of Base first and ${sim.why}. Nothing was sent.`);
    if (o.open && !o.open()) throw new Error('Closed. Nothing was sent.');
    await stillSame(eth, from, CHAIN_ID, 'Nothing was sent.');
    // NIGHT-2ad (before the user is told to confirm): on a phone the page may be gone while the wallet app sends; the note (cleared by the form when the
    // send ends in the page) makes the next send card wait until the user checked the wallet (as Swap, NIGHT-2f)
    await noteAsked(onBase(read), { account: from, chainId: CHAIN_ID, what: `${amt} to ${p.to.address.slice(0, 6)}…${p.to.address.slice(-4)} on Base`, kind: 'send' });
    step('sign', `Confirm it in your wallet: ${amt} to ${p.to.address.slice(0, 6)}…${p.to.address.slice(-4)}. Check that the wallet shows the same full address.`);
    // NIGHT-2e: the recipient's balance before, so a sped-up send (new hash) can still be seen arriving
    const before = await balanceOf(read, p.asset, p.to.address).catch(() => undefined);
    const quiet = stillWaiting(() => step('sign', TX_WAIT_NOTE));
    const answer = await eth.request({ method: 'eth_sendTransaction', params: [{ from, to: tx.to, data: tx.data, value: '0x' + tx.value.toString(16), chainId: '0x' + CHAIN_ID.toString(16) }] }).finally(quiet)
      .catch((e: unknown) => { throw txRefusal(e, { chainId: CHAIN_ID }) ?? e; }); // NIGHT-2ac
    const hash = txHashOf(answer);
    if (!hash) throw new WalletError(NO_HASH);
    sent = true;
    step('mining', 'Sent. Waiting for the network.');
    const w = await watchTx(onBase(read), hash, from, { pollMs: o.pollMs, waitMs: o.waitMs ?? 600_000, slowMs: 180_000, open: o.open,
      onSlow: () => step('mining', slowNote(3)) });
    if (w.state === 'done' || w.state === 'reverted') return { state: w.state, hash };
    if (w.state === 'unseen') return { state: 'unseen', hash, known: w.known };
    // replaced: did the recipient's balance go up by the amount? (read up to three times; a node may lag a block)
    let arrived: boolean | undefined;
    for (let i = 0; i < 3 && before !== undefined; i++) {
      const now = await balanceOf(read, p.asset, p.to.address).catch(() => undefined);
      arrived = now === undefined ? arrived : now - before >= p.amount;
      if (arrived) break;
      await new Promise((ok) => setTimeout(ok, o.pollMs ?? 2000));
    }
    return { state: 'replaced', hash, arrived };
  } catch (e: any) {
    if (sent) throw e;
    if (e instanceof WalletError && e.code !== 4100) throw e;
    if (isDeclined(e) || (walletCode(e) === undefined && !(e instanceof WalletError) && /reject|denied|cancel/i.test(String(e?.message)))) throw new WalletError('You declined in the wallet. Nothing was sent.');
    if (walletCode(e) !== undefined) throw await afterTxError(eth, e, 'The wallet did not send it');
    throw e;
  }
}

export function sendResultText(r: SendResult, amt: string): string {
  return r.state === 'done' ? `Sent: ${amt} arrived on Base (confirmed).`
    : r.state === 'reverted' ? `The transaction failed on Base (reverted): nothing was moved. Only the network fee was paid.`
    : r.state === 'replaced' ? (r.arrived ? `${REPLACED_NOTE} ${amt} arrived (the recipient's balance went up by it).`
      : r.arrived === false ? `${REPLACED_NOTE} The recipient's balance did not go up (it was probably a cancel): nothing was moved.`
      : `${REPLACED_NOTE} The recipient's balance could not be read; check your wallet's activity list before sending again.`)
    : r.state === 'unseen' && r.known === false ? 'The network has not seen this transaction after 10 minutes: your wallet may have dropped it. Check its activity list before sending again.'
    : 'Sent, but not confirmed after 10 minutes. It may still land: check your wallet\'s activity list before sending again.';
}
