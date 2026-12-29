// W1: wallet insight. The user gives an address; this device reads public onchain data (Base and Ethereum mainnet,
// read-only) through r0's relay (gateway route /chain/read, Oblivious HTTP), turns it into a plain report and attaches
// it to the message like a document, so it reaches the model only inside the end-to-end encrypted body.
// Nothing here signs or sends. Token names and symbols come from the fixed list below, never from the chain, so a
// token contract cannot put instructions for the model into the report; spenders are shown as addresses only.

import { pastedAddress } from './pastedAddress.ts';
import { relayJson, relayReadError } from './chainRelay.ts';

export type ChainId = 'base' | 'ethereum';
export interface Token { symbol: string; address: string; decimals: number }

export const TOKENS: Record<ChainId, Token[]> = {
  base: [
    { symbol: 'USDC', address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 },
    { symbol: 'USDbC', address: '0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA', decimals: 6 },
    { symbol: 'WETH', address: '0x4200000000000000000000000000000000000006', decimals: 18 },
    { symbol: 'DAI', address: '0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb', decimals: 18 },
    { symbol: 'cbBTC', address: '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf', decimals: 8 },
    { symbol: 'cbETH', address: '0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22', decimals: 18 },
  ],
  ethereum: [
    { symbol: 'USDC', address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', decimals: 6 },
    { symbol: 'USDT', address: '0xdAC17F958D2ee523a2206206994597C13D831ec7', decimals: 6 },
    { symbol: 'DAI', address: '0x6B175474E89094C44Da98b954EedeAC495271d0F', decimals: 18 },
    { symbol: 'WETH', address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', decimals: 18 },
    { symbol: 'WBTC', address: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599', decimals: 8 },
  ],
};
export const CHAIN_NAME: Record<ChainId, string> = { base: 'Base', ethereum: 'Ethereum' };
/** Approval logs are searched back from the newest block in windows of `span` blocks. The free public node serves
 *  50,000-block searches about a month back on Base, but on Ethereum only the newest 10,000 blocks (about 1.4 days).
 *  Base makes 5 blocks a second (measured 2026-12-21), so 100 windows are about 11 days. The period in the report comes
 *  from the time of the oldest block searched, never from an assumed block time: chains change it. */
export const LOG_WINDOWS: Record<ChainId, { span: number; windows: number }> = { base: { span: 50_000, windows: 100 }, ethereum: { span: 10_000, windows: 1 } };
const PER_TRIP = 50; // calls in one relay trip (the gateway takes 60)
const MAX_APPROVALS = 20;
/** W-suite A3: recent token transfers are searched in the newest windows only (Base about 11 days, Ethereum about 33 hours). */
export const ACTIVITY_WINDOWS: Record<ChainId, number> = { base: 10, ethereum: 1 };
const BLOCK_SECS: Record<ChainId, number> = { base: 2, ethereum: 12 };
const MAX_ACTIVITY = 12;
/** Contracts that many people approved long ago. Their allowance is read directly, so an approval older than the
 *  searched period is found too. */
export const USUAL_SPENDERS: Record<ChainId, { name: string; address: string }[]> = {
  base: [
    { name: 'Permit2', address: '0x000000000022d473030f116ddee9f6b43ac78ba3' },
    { name: 'Uniswap v3 SwapRouter02', address: '0x2626664c2603336e57b271c5c0b26f421741e481' },
    { name: '1inch router v6', address: '0x111111125421ca6dc452d289314280a0f8842a65' },
  ],
  ethereum: [
    { name: 'Permit2', address: '0x000000000022d473030f116ddee9f6b43ac78ba3' },
    { name: 'Uniswap v3 SwapRouter02', address: '0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45' },
    { name: 'Uniswap v2 router', address: '0x7a250d5630b4cf539739df2c5dacb4c659f2488d' },
    { name: '1inch router v6', address: '0x111111125421ca6dc452d289314280a0f8842a65' },
  ],
};

/** NIGHT-2ai: NFT permissions (setApprovalForAll: every item of a collection) are not searched. The public node refuses a
 *  log search that names no contract, and a phishing collection can be any contract; an empty list must not read as
 *  "nothing can take my NFTs". */
export const NFT_NOT_CHECKED = 'NFT permissions (approve all, which lets a contract or address take every item of a collection) are not checked: the public node r0 reads cannot search them. A phishing site often asks for exactly this; check them with an approval checker you trust.';
export const APPROVAL_TOPIC = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925';
const UNLIMITED = 2n ** 128n; // MaxUint256 and the usual "infinite" values are far above this

export type Call = { method: string; params: unknown[] };
export type Reader = (chain: ChainId, calls: Call[]) => Promise<{ result?: unknown; error?: string }[]>;

/** Checks an address typed or pasted by the user. Mixed case must match the EIP-55 checksum. Throws a plain sentence. */
export async function parseAddress(text: string): Promise<`0x${string}`> {
  const t = pastedAddress(text); // NIGHT-2o: invisible characters, ethereum: links, explorer pages
  if (!/^0x[0-9a-fA-F]{40}$/.test(t)) throw new Error('Enter an address: 0x followed by 40 hexadecimal characters.');
  const { getAddress } = await import('viem');
  const sum = getAddress(t.toLowerCase());
  if (t !== t.toLowerCase() && t !== t.toUpperCase().replace(/^0X/, '0x') && t !== sum) throw new Error('This address has a typo: its upper and lower case letters do not match its checksum.');
  return sum as `0x${string}`;
}

const pad32 = (hex: string) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0');
const big = (x: unknown): bigint => (typeof x === 'string' && /^0x[0-9a-fA-F]*$/.test(x) && x.length > 2 ? BigInt(x.length > 66 ? x.slice(0, 66) : x) : 0n);
/** A number the node really answered; undefined when the read failed. A failed read is never shown as zero. */
const got = (r?: { result?: unknown; error?: string }): bigint | undefined => (!r || r.error || typeof r.result !== 'string' || !/^0x[0-9a-fA-F]*$/.test(r.result) ? undefined : big(r.result));
const DELEGATED = /^0xef0100([0-9a-f]{40})$/i;
type SpenderKind = 'contract' | 'plain' | 'delegated';
const addrFromTopic = (t: string) => ('0x' + t.slice(-40)).toLowerCase();

/** 1234567890n with 6 decimals -> "1,234.56789" (at most 6 decimals, no rounding up). */
export function formatUnits(v: bigint, decimals: number): string {
  const neg = v < 0n; if (neg) v = -v;
  const base = 10n ** BigInt(decimals);
  const whole = (v / base).toLocaleString('en');
  let frac = decimals ? (v % base).toString().padStart(decimals, '0').slice(0, 6).replace(/0+$/, '') : '';
  const s = frac ? `${whole}.${frac}` : whole;
  return (neg ? '-' : '') + (s === '0' && v > 0n ? '<0.000001' : s);
}

export interface Approval {
  token: string; tokenName: string; decimals: number; spender: string; /** a contract from USUAL_SPENDERS */ spenderName?: string;
  /** What the spender may take now. Undefined: it could not be read, which is not the same as nothing. */ amount?: bigint;
  unlimited: boolean; active: boolean; /** Undefined: could not be read. */ spenderKind?: SpenderKind;
}
export interface ChainReport {
  chain: ChainId; ok: boolean; error?: string; block?: bigint; native?: bigint; nonce?: bigint; isContract?: boolean;
  /** EIP-7702: a key account whose code points to a contract that can act for it. */ delegate?: string;
  tokens: { symbol: string; amount: bigint; decimals: number }[];
  /** Things that could not be read, in words. */ unread: string[];
  approvals: Approval[]; approvalsSearched: number; approvalsPartial: boolean;
  /** Time of the oldest block searched (Unix seconds), when the node said it. */ approvalsSince?: number;
  /** More (token, spender) pairs were found than are listed. */ approvalsCut?: number;
  /** W-suite A3: newest transfers of the listed tokens in or out, in the last activityBlocks blocks. */
  activity?: Transfer[]; activityBlocks?: number; activityPartial?: boolean; activityCut?: number;
}
export interface Transfer { dir: 'in' | 'out'; tokenName: string; decimals: number; amount: bigint; other: string; block: bigint }
export interface Insight { address: string; readAt: string; chains: ChainReport[]; risks: string[]; /** W4: verified names, by lower-case address */ names?: Record<string, import('./names.ts').Name>; /** W5: the user's own labels */ labels?: Record<string, string> }

async function readChain(read: Reader, chain: ChainId, owner: string): Promise<ChainReport> {
  const rep: ChainReport = { chain, ok: false, tokens: [], unread: [], approvals: [], approvalsSearched: 0, approvalsPartial: false };
  const toks = TOKENS[chain];
  const first: Call[] = [
    { method: 'eth_blockNumber', params: [] },
    { method: 'eth_getBalance', params: [owner, 'latest'] },
    { method: 'eth_getTransactionCount', params: [owner, 'latest'] },
    { method: 'eth_getCode', params: [owner, 'latest'] },
    ...toks.map((t) => ({ method: 'eth_call', params: [{ to: t.address, data: '0x70a08231' + pad32(owner) }, 'latest'] })),
  ];
  let r1;
  try { r1 = await read(chain, first); } catch (e) { rep.error = (e as Error).message; return rep; }
  if (r1[0]?.error || r1[1]?.error) { rep.error = r1[0]?.error ?? r1[1]?.error; return rep; }
  rep.ok = true;
  rep.block = big(r1[0].result); rep.native = big(r1[1].result); rep.nonce = got(r1[2]);
  if (rep.nonce === undefined) rep.unread.push('the number of transactions sent');
  if (r1[3]?.error || typeof r1[3]?.result !== 'string') rep.unread.push('the account type');
  else {
    const d = DELEGATED.exec(r1[3].result);
    if (d) rep.delegate = '0x' + d[1].toLowerCase(); else rep.isContract = r1[3].result.length > 2;
  }
  toks.forEach((t, i) => { const v = got(r1[4 + i]); if (v === undefined) rep.unread.push(`the ${t.symbol} balance`); else if (v > 0n) rep.tokens.push({ symbol: t.symbol, amount: v, decimals: t.decimals }); });

  // ERC-20 approvals this address gave on the listed tokens in the searched windows, and what the usual contracts may
  // take whenever that was approved.
  const logCalls: Call[] = [];
  const { span, windows } = LOG_WINDOWS[chain];
  let oldest = rep.block;
  for (let w = 0; w < windows; w++) {
    const to = rep.block - BigInt(w * span); let from = to - BigInt(span - 1);
    if (to < 0n) break;
    if (from < 0n) from = 0n;
    oldest = from;
    logCalls.push({ method: 'eth_getLogs', params: [{ fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16), address: toks.map((t) => t.address), topics: [APPROVAL_TOPIC, '0x' + pad32(owner)] }] });
  }
  const usual = USUAL_SPENDERS[chain].flatMap((s) => toks.map((t) => ({ s, t })));
  const allowance = (token: string, spender: string): Call => ({ method: 'eth_call', params: [{ to: token, data: '0xdd62ed3e' + pad32(owner) + pad32(spender) }, 'latest'] });
  const trips: Call[][] = [];
  for (let i = 0; i < logCalls.length; i += PER_TRIP) trips.push(logCalls.slice(i, i + PER_TRIP));
  const none = (n: number) => Array.from({ length: n }, () => ({ error: 'not read' }) as { result?: unknown; error?: string });
  const safe = (calls: Call[]) => read(chain, calls).catch(() => none(calls.length));
  // A3: transfers out of and into this address, newest windows only.
  const TRANSFER_TOPIC = (await import('viem')).toEventSelector('Transfer(address,address,uint256)');
  const actCalls: Call[] = [];
  for (let w = 0; w < ACTIVITY_WINDOWS[chain]; w++) {
    const to = rep.block - BigInt(w * span); let from = to - BigInt(span - 1);
    if (to < 0n) break;
    if (from < 0n) from = 0n;
    const range = { fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16), address: toks.map((t) => t.address) };
    actCalls.push({ method: 'eth_getLogs', params: [{ ...range, topics: [TRANSFER_TOPIC, '0x' + pad32(owner)] }] }, { method: 'eth_getLogs', params: [{ ...range, topics: [TRANSFER_TOPIC, null, '0x' + pad32(owner)] }] });
  }
  const actTrips: Call[][] = [];
  for (let i = 0; i < actCalls.length; i += PER_TRIP) actTrips.push(actCalls.slice(i, i + PER_TRIP));
  const [[direct, ...found], actFound] = await Promise.all([
    Promise.all([
      safe([{ method: 'eth_getBlockByNumber', params: ['0x' + oldest.toString(16), false] }, ...usual.map((u) => allowance(u.t.address, u.s.address))]),
      ...trips.map(safe),
    ]),
    Promise.all(actTrips.map(safe)),
  ]);
  const moves: any[] = [];
  for (const x of actFound.flat()) { if (Array.isArray(x.result)) moves.push(...x.result); else rep.activityPartial = true; }
  const me = '0x' + pad32(owner);
  const tl = moves.filter((l) => l && Array.isArray(l.topics) && l.topics[0] === TRANSFER_TOPIC && l.topics.length === 3)
    .map((l) => {
      const known = toks.find((t) => t.address.toLowerCase() === String(l.address).toLowerCase());
      const out = String(l.topics[1]).toLowerCase() === me;
      return known && { dir: out ? 'out' : 'in', tokenName: known.symbol, decimals: known.decimals, amount: big(l.data), other: addrFromTopic(out ? l.topics[2] : l.topics[1]), block: big(l.blockNumber), key: `${l.transactionHash}:${l.logIndex}` };
    }).filter(Boolean) as (Transfer & { key: string })[];
  const uniq = [...new Map(tl.map((t) => [t.key, t])).values()].sort((a, b) => Number(b.block - a.block));
  rep.activity = uniq.slice(0, MAX_ACTIVITY).map(({ key: _k, ...t }) => t);
  if (uniq.length > MAX_ACTIVITY) rep.activityCut = uniq.length - MAX_ACTIVITY;
  rep.activityBlocks = Math.min(ACTIVITY_WINDOWS[chain] * span, Number(rep.block) + 1);
  if (rep.activityPartial) rep.unread.push('part of the recent transfers');
  const since = Number(big((direct[0]?.result as any)?.timestamp)); if (since > 0) rep.approvalsSince = since;
  let logs: any[] = [];
  for (const x of found.flat()) { if (Array.isArray(x.result)) { rep.approvalsSearched++; logs.push(...x.result); } else rep.approvalsPartial = true; }
  // Newest first; one entry per (token, spender).
  logs = logs.filter((l) => l && typeof l.address === 'string' && Array.isArray(l.topics)).sort((a, b) => Number(big(b.blockNumber) - big(a.blockNumber)));
  const seen = new Map<string, Approval>(), more = new Set<string>();
  for (const l of logs) {
    if (l.topics[0] !== APPROVAL_TOPIC || l.topics.length !== 3 || typeof l.topics[2] !== 'string') continue;
    const token = String(l.address).toLowerCase(), spender = addrFromTopic(l.topics[2]);
    const known = toks.find((t) => t.address.toLowerCase() === token);
    if (!known) continue; // only the listed tokens were asked for
    const key = `${token}:${spender}`;
    if (seen.has(key)) continue;
    if (seen.size >= MAX_APPROVALS) { more.add(key); continue; }
    seen.set(key, { token, tokenName: known.symbol, decimals: known.decimals, spender, unlimited: false, active: false });
  }
  const set = (a: Approval, v: bigint | undefined) => { a.amount = v; a.unlimited = v !== undefined && v >= UNLIMITED; a.active = v !== undefined && v > 0n; };
  const list = [...seen.values()];
  if (list.length) {
    // The current state, not the logged one: an approval may have been lowered or revoked since.
    const r3 = await safe(list.flatMap((a) => [allowance(a.token, a.spender), { method: 'eth_getCode', params: [a.spender, 'latest'] }]));
    list.forEach((a, i) => {
      set(a, got(r3[2 * i]));
      const code = r3[2 * i + 1];
      a.spenderKind = !code || code.error || typeof code.result !== 'string' ? undefined : DELEGATED.test(code.result) ? 'delegated' : code.result.length > 2 ? 'contract' : 'plain';
    });
  }
  let usualUnread = 0;
  usual.forEach(({ s, t }, i) => {
    const v = got(direct[i + 1]), key = `${t.address.toLowerCase()}:${s.address}`;
    const old = seen.get(key);
    if (old) { old.spenderName = s.name; return; }
    if (v === undefined) { usualUnread++; return; }
    if (v === 0n) return;
    const a: Approval = { token: t.address.toLowerCase(), tokenName: t.symbol, decimals: t.decimals, spender: s.address, spenderName: s.name, unlimited: false, active: false, spenderKind: 'contract' };
    set(a, v); list.push(a); more.delete(key);
  });
  if (more.size) rep.approvalsCut = more.size;
  if (usualUnread) rep.unread.push(`${usualUnread} of ${usual.length} allowances of well-known contracts`);
  if (rep.approvalsPartial) rep.unread.push('part of the approval history');
  rep.approvals = list;
  return rep;
}

/** Local checks, written as plain sentences. The model gets them too, as hints, not as conclusions. */
export function risksOf(chains: ChainReport[]): string[] {
  const out: string[] = [];
  for (const c of chains) {
    if (!c.ok) { out.push(`${CHAIN_NAME[c.chain]}: could not be read, so this report says nothing about it.`); continue; }
    const n = CHAIN_NAME[c.chain];
    for (const a of c.approvals) {
      if (a.amount === undefined) { out.push(`${n}: ${short(a.spender)} was allowed to move your ${a.tokenName}; whether it still may could not be read. Treat it as active and check again.`); continue; }
      if (!a.active) continue;
      if (a.spenderKind === 'delegated') out.push(`${n}: ${short(a.spender)} may move your ${a.tokenName} and is a key account that runs delegated code (EIP-7702), not an ordinary contract: whoever holds its key can take the tokens. That is a common sign of a phishing signature.`);
      else if (a.spenderKind === undefined) out.push(`${n}: ${short(a.spender)} may move ${a.unlimited ? 'all of ' : ''}your ${a.tokenName}; whether it is a contract could not be read.`);
      else if (a.spenderKind === 'plain') out.push(`${n}: ${short(a.spender)} may move your ${a.tokenName} and is a plain address, not a contract. Approvals to plain addresses are a common sign of a phishing signature.`);
      else if (a.unlimited) out.push(`${n}: unlimited ${a.tokenName} approval to ${a.spenderName ? `${a.spenderName} (${short(a.spender)})` : short(a.spender)}. If that contract is compromised it can take all of this token.`);
    }
    if (c.delegate) out.push(`${n}: this key account has delegated to the contract ${short(c.delegate)} (EIP-7702), which can act for it, including moving its funds. Make sure you set this up yourself; a delegation signed on a phishing site is a known way to drain an account.`);
    if (c.approvalsCut) out.push(`${n}: ${c.approvalsCut} more approvals were found than this report lists. Use an approval checker you trust to see all of them.`);
    if (c.unread.length) out.push(`${n}: this report is incomplete. Could not be read: ${c.unread.join(', ')}. Read it again before relying on it.`);
    if (c.isContract) out.push(`${n}: this address is a contract (for example a smart wallet or a multisig), not a plain key account.`);
    // NIGHT-2ah: address poisoning. A scammer moves 0 (or a speck of) a token between this account and an address
    // that starts and ends like one it really pays, so that a copy from the history picks the scammer's address.
    const zero = new Map<string, Set<string>>();
    for (const t of c.activity ?? []) if (t.amount === 0n) zero.set(t.other, (zero.get(t.other) ?? new Set()).add(t.tokenName));
    for (const [a, toks] of zero) out.push(`${n}: transfers of 0 ${[...toks].join(' / ')} with ${a}. Nothing moved: a transfer of nothing is a known scam trick (address poisoning) that puts a look-alike address in your history so you copy it next time. Never copy an address from your transaction history.`);
    // NIGHT-2aj: the same trick with a speck of a real token received (0.000001 USDC): worth nothing, and not something
    // people send each other.
    const speck = new Map<string, Set<string>>();
    for (const t of c.activity ?? []) if (t.dir === 'in' && isSpeck(t)) speck.set(t.other, (speck.get(t.other) ?? new Set()).add(`${formatUnits(t.amount, t.decimals)} ${t.tokenName}`));
    for (const [a, got] of speck) out.push(`${n}: received only ${[...got].join(' and ')} from ${a}. An amount that small is worth nothing and is a known scam trick (address poisoning): it puts an address in your history that looks like one you use, so you copy it next time. Never copy an address from your transaction history.`);
    for (const [a, b] of lookAlikePairs(c.activity ?? [])) out.push(`${n}: ${a} and ${b} look alike (same first and last characters) but are different addresses, and both are in this history. One of them is most likely a scammer's look-alike (address poisoning). Compare every character, and never copy an address from your transaction history.`);
  }
  return out;
}

/** NIGHT-2aj: a received amount worth under about a cent: under 0.01 of a dollar coin, under 0.000005 of an ETH or a BTC
 *  token. 0 is the NIGHT-2ah case. */
const DOLLARS = new Set(['USDC', 'USDbC', 'DAI', 'USDT']);
export function isSpeck(t: Pick<Transfer, 'amount' | 'decimals' | 'tokenName'>): boolean {
  if (t.amount <= 0n) return false;
  const unit = 10n ** BigInt(t.decimals);
  return DOLLARS.has(t.tokenName) ? t.amount * 100n < unit : t.tokenName === 'cbBTC' ? t.amount * 10_000_000n < unit : t.amount * 200_000n < unit;
}
/** Same first 4 and last 4 hex characters, different address: what a wallet screen shows of an address. */
const looksLike = (a: string, b: string) => { const x = a.toLowerCase(), y = b.toLowerCase(); return x !== y && x.slice(0, 6) === y.slice(0, 6) && x.slice(-4) === y.slice(-4); };
function lookAlikePairs(activity: Transfer[]): [string, string][] {
  const addrs = [...new Map(activity.map((t) => [t.other.toLowerCase(), t.other])).values()];
  const pairs: [string, string][] = [];
  for (let i = 0; i < addrs.length; i++) for (let j = i + 1; j < addrs.length; j++) if (looksLike(addrs[i], addrs[j])) pairs.push([addrs[i], addrs[j]]);
  return pairs;
}

export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export async function gatherInsight(read: Reader, address: string, chains: ChainId[] = ['base', 'ethereum']): Promise<Insight> {
  const reps = await Promise.all(chains.map((c) => readChain(read, c, address)));
  // W4: names (Basename / ENS, checked both ways) for the address and the spenders, through the same reader.
  const { lookupNames } = await import('./names.ts');
  const names = await lookupNames(read, [address, ...reps.flatMap((c) => c.approvals.map((a) => a.spender))]).catch(() => ({}));
  return { address, readAt: new Date().toISOString(), chains: reps, risks: risksOf(reps), names };
}

const KIND = { contract: 'contract', plain: 'plain address', delegated: 'key account with an EIP-7702 delegation', unread: 'contract or not: could not be read' } as const;

/** "in the last 5,000,000 blocks (about 12 days, since 2026-12-10 08:00 UTC)". The time is the oldest block's own. */
export function searchedPeriod(c: ChainReport, readAt: string): string {
  const { span, windows } = LOG_WINDOWS[c.chain];
  const blocks = Math.min(windows * span, Number(c.block ?? 0n) + 1);
  if (!c.approvalsSince) return `in the last ${blocks.toLocaleString('en')} blocks`;
  const hours = Math.max(1, Math.round((Date.parse(readAt) / 1000 - c.approvalsSince) / 3600));
  return `in the last ${blocks.toLocaleString('en')} blocks (about ${hours >= 48 ? Math.round(hours / 24) + ' days' : hours + (hours === 1 ? ' hour' : ' hours')}, since ${new Date(c.approvalsSince * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC)`;
}

/** The report the model reads (inside the encrypted message). Plain text, every number with its unit. */
export function insightText(x: Insight): string {
  const nm = (a: string) => {
    const n = x.names?.[a.toLowerCase()], l = x.labels?.[a.toLowerCase()];
    return (l ? ` (your label: "${l.replace(/"/g, "'")}")` : '') + (n ? ` (name: ${n.name}, ${n.label}, checked both ways)` : '');
  };
  const L: string[] = [
    `Wallet report for ${x.address}${nm(x.address)}`,
    `Read at ${x.readAt} from public blockchain nodes through r0's relay. Read-only: nothing was signed or sent.`,
    `Only the tokens listed below were checked (a fixed list of common tokens); other tokens may be held.`,
    '',
  ];
  for (const c of x.chains) {
    const n = CHAIN_NAME[c.chain];
    L.push(`## ${n} (mainnet)`);
    if (!c.ok) { L.push(`Not read: ${(c.error ?? 'no answer').replace(/\.+$/, '')}.`, ''); continue; }
    L.push(`Block: ${c.block}`, `Account type: ${c.delegate === undefined && c.isContract === undefined ? 'could not be read' : c.delegate ? `plain key account (EOA) with an EIP-7702 delegation to ${c.delegate}` : c.isContract ? 'contract' : 'plain key account (EOA)'}`,
      `ETH balance: ${formatUnits(c.native!, 18)} ETH`, `Transactions sent (nonce): ${c.nonce ?? 'could not be read'}`);
    const missing = TOKENS[c.chain].map((t) => t.symbol).filter((s) => c.unread.includes(`the ${s} balance`));
    if (missing.length) L.push(`Token balances that could not be read: ${missing.join(', ')}`);
    L.push(c.tokens.length ? `Token balances: ${c.tokens.map((t) => `${formatUnits(t.amount, t.decimals)} ${t.symbol}`).join(', ')}` : `Token balances: none of ${TOKENS[c.chain].map((t) => t.symbol).filter((s) => !missing.includes(s)).join(', ') || '(nothing was read)'}`);
    if (c.activity) {
      const days = (c.activityBlocks! * BLOCK_SECS[c.chain]) / 86400;
      L.push(`Recent transfers of the listed tokens in the last ${c.activityBlocks!.toLocaleString('en')} blocks (about ${days >= 2 ? Math.round(days) + ' days' : Math.round(days * 24) + ' hours'})${c.activityPartial ? ' (incomplete: some blocks could not be read)' : ''}, newest first. ETH sent directly is not in this list (it leaves no log):`);
      if (!c.activity.length) L.push('- none found');
      const twins = new Set(lookAlikePairs(c.activity).flat().map((a) => a.toLowerCase()));
      for (const t of c.activity) {
        const ago = Math.max(1, Math.round((Number(c.block! - t.block) * BLOCK_SECS[c.chain]) / 3600));
        L.push(`- ${t.dir === 'out' ? 'sent' : 'received'} ${formatUnits(t.amount, t.decimals)} ${t.tokenName} ${t.dir === 'out' ? 'to' : 'from'} ${t.other}${nm(t.other)} (block ${t.block}, about ${ago >= 48 ? Math.round(ago / 24) + ' days' : ago + (ago === 1 ? ' hour' : ' hours')} ago)${t.amount === 0n ? ' (nothing moved: see the checks below)' : t.dir === 'in' && isSpeck(t) ? ' (a speck: see the checks below)' : ''}${twins.has(t.other.toLowerCase()) ? ' (LOOK-ALIKE of another address in this list: see the checks below)' : ''}`);
      }
      if (c.activityCut) L.push(`- and ${c.activityCut} older transfers in the same period, not listed`);
    }
    L.push(`Approvals of the listed tokens given by this address ${searchedPeriod(c, x.readAt)}${c.approvalsPartial ? ' (the search was incomplete: some blocks could not be read)' : ''}. Older approvals were not searched, except those to ${USUAL_SPENDERS[c.chain].map((s) => s.name).join(', ')}, which were read directly:`);
    if (!c.approvals.length) L.push('- none found');
    for (const a of c.approvals) {
      const amount = a.unlimited ? 'unlimited' : a.amount !== undefined ? `${formatUnits(a.amount, a.decimals)} ${a.tokenName}` : 'unknown';
      L.push(`- ${a.tokenName} (${a.token}) -> spender ${a.spender}${nm(a.spender)} (${a.spenderName ? `${a.spenderName}, ` : ''}${KIND[a.spenderKind ?? 'unread']}): ${a.amount === undefined ? 'COULD NOT BE READ, may still be active' : a.active ? 'still active, ' + amount : 'no longer active (revoked or used up)'}`);
    }
    L.push(`Not checked: ${NFT_NOT_CHECKED}`, '');
  }
  L.push('## Checks made on the device');
  L.push(...(x.risks.length ? x.risks.map((r) => '- ' + r) : ['- nothing flagged']));
  return L.join('\n');
}

/** Adds a risk when the address imitates one of the user's own, or one of its spenders does. */
export async function addImitations(x: Insight, own: { address: string; label: string }[]): Promise<void> {
  const { imitates, imitationText } = await import('./addressBook.ts');
  for (const a of new Set([x.address, ...x.chains.flatMap((c) => [...c.approvals.map((p) => p.spender), ...(c.activity ?? []).map((t) => t.other)])].map((s) => s.toLowerCase()))) {
    const hit = imitates(a, own);
    if (hit) x.risks.unshift(imitationText(a, hit));
  }
}

/** The question put in the message box when it is empty (the user can change it before sending). */
export { DEFAULT_QUESTION } from './walletQuestion.ts';

/** NIGHT-48b: what to say when no chain could be read. A lost or stalled connection on this device is named as such
 *  ('Try again in a minute' sent people to wait for r0 while their own network was down). */
export function noChainText(chains: ChainReport[]): string {
  const own = chains.map((c) => c.error).find((e) => e && /Check your connection/.test(e));
  return own ? `No chain could be read. ${own}` : 'No chain could be read right now. Try again in a minute.';
}

/** One-line summary for the attachment chip. */
export function insightSummary(x: Insight): string {
  const ok = x.chains.filter((c) => c.ok).map((c) => CHAIN_NAME[c.chain]);
  const appr = x.chains.reduce((n, c) => n + c.approvals.filter((a) => a.active).length, 0);
  const not = x.chains.filter((c) => !c.ok).map((c) => CHAIN_NAME[c.chain]);
  return [ok.length ? ok.join(' + ') + (not.length ? ` (${not.join(', ')} not read)` : '') : 'no chain answered', `${appr} active approval${appr === 1 ? '' : 's'} found`, x.risks.length ? `${x.risks.length} flag${x.risks.length === 1 ? '' : 's'}` : 'nothing flagged'].join(' · ');
}

/** Reads through r0's relay (Oblivious HTTP): the gateway route forwards only read methods to a public node. */
export function relayReader(cfg: import('./api.ts').Config): Reader {
  return async (chain, calls) => {
    const { ohttp } = await import('./api.ts');
    const r = await relayJson<{ results?: { result?: unknown; error?: string }[]; error?: string }>(ohttp(cfg), '/chain/read', { chain, calls });
    if (r.status !== 200 || !Array.isArray(r.data?.results)) throw relayReadError(r.status, r.data?.error);
    return r.data.results;
  };
}
