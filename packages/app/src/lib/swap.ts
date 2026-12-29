// W7: swap from chat, Base Sepolia (test network) only. The user writes what to swap ("buy 100 USDC of ETH"); this
// device reads the amount and tokens from the user's own words (never from the model), gets a quote from Uniswap v3 on
// Base Sepolia through r0's relay, and builds the transactions for a confirmation card. The user signs and sends each
// transaction in their own wallet; r0 and the model never sign, never send, never pick an amount and give no buy or sell
// advice. Hard limits: Base Sepolia only, ETH and USDC only (anything else is refused), a per-trade cap the user sets,
// exact-amount approvals only, at most 3% slippage.
import { latinDigits } from './digits.ts';
import { decodeFunctionResult, encodeFunctionData, parseAbi, parseUnits, formatUnits as fmt } from 'viem';
import { dataSuffix, withSuffix, R0_BUILDER_CODE } from '../../../gateway/src/builderCode.ts';

// W-trade: the same code serves Base mainnet with a short fixed token list. Mainnet is OFF until the owner writes
// "TRADE GO": the app only offers it when the gateway config says so (tradeMainnet), and the gateway reads that from
// R0_TRADE_MAINNET.
export type Net = 'base-sepolia' | 'base';
export interface Tok { symbol: string; address: `0x${string}`; decimals: number; native: boolean;
  /** Mainnet: the smallest reference size for the price impact, about 5 USD (W-trade-ref). */ ref?: bigint }
export interface NetSpec { chainId: number; name: string; test: boolean; quoter: `0x${string}`; router: `0x${string}`; tokens: Record<string, Tok> }
const WETH = '0x4200000000000000000000000000000000000006';
export const NETS: Record<Net, NetSpec> = {
  /** Uniswap v3 on Base Sepolia; checked live 2026-12-20 (code at each address, USDC/WETH pools with liquidity). */
  'base-sepolia': { chainId: 84532, name: 'Base Sepolia (test network)', test: true, quoter: '0xC5290058841028F1614F3A6F0F5816cAd0df5E27', router: '0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4',
    tokens: { ETH: { symbol: 'ETH', address: WETH, decimals: 18, native: true }, USDC: { symbol: 'USDC', address: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', decimals: 6, native: false } } },
  /** Uniswap v3 on Base; QuoterV2 and SwapRouter02 checked on chain 2026-12-23. Tokens by address only: a name or
   *  symbol from anywhere else is never looked up, so a look-alike token cannot be bought here. */
  base: { chainId: 8453, name: 'Base', test: false, quoter: '0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a', router: '0x2626664c2603336E57B271c5C0b26F421741e481',
    tokens: {
      ETH: { symbol: 'ETH', address: WETH, decimals: 18, native: true, ref: 2n * 10n ** 15n },
      USDC: { symbol: 'USDC', address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6, native: false, ref: 5n * 10n ** 6n },
      cbBTC: { symbol: 'cbBTC', address: '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf', decimals: 8, native: false, ref: 5_000n },
      cbETH: { symbol: 'cbETH', address: '0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22', decimals: 18, native: false, ref: 2n * 10n ** 15n },
      AERO: { symbol: 'AERO', address: '0x940181a94A35A4569E4529A3CDfB74e38FD98631', decimals: 18, native: false, ref: 5n * 10n ** 18n },
    } },
};
/** Base Sepolia, kept for the W7 callers. */
export const CHAIN_ID = NETS['base-sepolia'].chainId;
export const NETWORK = NETS['base-sepolia'].name;
export const UNI = { quoter: NETS['base-sepolia'].quoter, router: NETS['base-sepolia'].router } as const;
export const TOKENS = NETS['base-sepolia'].tokens;
export type Sym = string;
const tok = (i: { net?: Net }, s: Sym) => NETS[i.net ?? 'base-sepolia'].tokens[s];
const net = (i: { net?: Net }) => NETS[i.net ?? 'base-sepolia'];
export const FEES = [100, 500, 3000, 10000] as const;
export const DEFAULT_SLIPPAGE_BPS = 50;
export const MAX_SLIPPAGE_BPS = 300;
/** SwapRouter02's "this contract" recipient: the router keeps WETH so it can unwrap it to ETH in the same call. */
const ADDRESS_THIS = '0x0000000000000000000000000000000000000002';
const DEADLINE_SECS = 20 * 60;

export interface Intent { pay: Sym; receive: Sym; amount: string; amountIn: bigint; /** default Base Sepolia */ net?: Net;
  /** W-trade-chat: "half my usdc". amountIn is 0 until resolvePart reads the balance on the device. */ part?: { num: number; den: number; label: string };
  /** after resolvePart: "half of your USDC" */ partOf?: string;
  /** W-trade-out: "buy 0.1 eth": the exact amount of `receive` (smallest units). amountIn is 0 until the quote; the
   *  quote's intent carries the quoted amount paid, and the plan pays at most that plus the slippage limit. */
  out?: bigint }
export type ParseResult = { intent: Intent } | { error: string } | undefined;

const SYM = (n: Net, s: string): Sym | 'unknown' => Object.keys(NETS[n].tokens).find((k) => k.toUpperCase() === s.toUpperCase()) ?? 'unknown';

/** "1,000": a comma before exactly three digits can be a thousands mark or a decimal comma. */
export const thousands = (s: string) => /^[1-9]\d{0,2},\d{3}$/.test(latinDigits(s).trim());

/** Reads a swap from the user's own words. Undefined when the text is not a swap request. Amounts must be written as
 *  numbers by the user: "all", "half", "max" or an amount the model suggested are never used. */
export function parseIntent(text: string, n: Net = 'base-sepolia'): ParseResult {
  const t = latinDigits(text).trim().replace(/\s+/g, ' ').replace(/[.!]$/, '');
  if (t.length > 120) return undefined;
  const N = '(\\d+(?:[.,]\\d+)?)', W = '([A-Za-z][A-Za-z0-9]{0,10})';
  const forms: [RegExp, (m: RegExpExecArray) => [string, string, string]][] = [
    [new RegExp(`^(?:please )?buy ${N} ${W} (?:of|worth of) ${W}$`, 'i'), (m) => [m[1], m[2], m[3]]],           // buy 100 USDC of ETH
    [new RegExp(`^(?:please )?buy ${W} (?:with|for|using) ${N} ${W}$`, 'i'), (m) => [m[2], m[3], m[1]]],        // buy ETH with 100 USDC
    [new RegExp(`^(?:please )?(?:swap|convert|exchange|trade|sell) ${N} ${W} (?:to|for|into) ${W}$`, 'i'), (m) => [m[1], m[2], m[3]]],
  ];
  for (const [re, pick] of forms) {
    const m = re.exec(t);
    if (!m) continue;
    const [amount, a, b] = pick(m);
    const pay = SYM(n, a), receive = SYM(n, b), list = Object.keys(NETS[n].tokens);
    if (pay === 'unknown' || receive === 'unknown') return { error: `Only ${list.slice(0, -1).join(', ')} and ${list.at(-1)} on ${NETS[n].name} can be swapped here. Other tokens are refused, so an unknown or look-alike token can never be bought by mistake.` };
    if (pay === receive) return { error: 'Pick two different tokens.' };
    const dec = NETS[n].tokens[pay].decimals;
    // "1,000" is a thousand to some and one to others: never guess an amount.
    if (thousands(amount)) return { error: `"${amount}" can mean ${amount.replace(',', '')} or ${amount.replace(',', '.')}. Write it without the comma.` };
    const clean = amount.replace(',', '.');
    if ((clean.split('.')[1] ?? '').length > dec) return { error: `${pay} has ${dec} decimals; use fewer digits after the point.` };
    const amountIn = parseUnits(clean, dec);
    if (amountIn <= 0n) return { error: 'The amount must be more than zero.' };
    return { intent: { pay, receive, amount: clean, amountIn, ...(n !== 'base-sepolia' ? { net: n } : {}) } };
  }
  // "buy 0.1 ETH with USDC": the user named what to receive, not what to pay. Only exact amounts in are supported.
  if (new RegExp(`^(?:please )?buy ${N} ${W} (?:with|for|using) ${W}$`, 'i').test(t)) return { error: 'Say how much you pay, for example "buy ETH with 100 USDC" or "swap 0.01 ETH to USDC".' };
  return undefined;
}

export type Call = { method: string; params: unknown[] };
export type Reader = (chain: Net, calls: Call[]) => Promise<{ result?: unknown; error?: string }[]>;

const Q = parseAbi(['function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160 sqrtPriceX96After,uint32 initializedTicksCrossed,uint256 gasEstimate)']);
const QO = parseAbi(['function quoteExactOutputSingle((address tokenIn,address tokenOut,uint256 amount,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountIn,uint160 sqrtPriceX96After,uint32 initializedTicksCrossed,uint256 gasEstimate)']);
const ERC20 = parseAbi(['function approve(address spender,uint256 amount)', 'function allowance(address owner,address spender) view returns (uint256)', 'function balanceOf(address) view returns (uint256)']);
export const ROUTER_ABI = parseAbi([
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256 amountOut)',
  'function exactOutputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountOut,uint256 amountInMaximum,uint160 sqrtPriceLimitX96)) payable returns (uint256 amountIn)',
  'function unwrapWETH9(uint256 amountMinimum,address recipient) payable',
  'function refundETH() payable',
  'function multicall(uint256 deadline,bytes[] data) payable returns (bytes[])',
]);

export interface Quote {
  intent: Intent; fee: number; amountOut: bigint; gasUnits: bigint; gasPrice?: bigint;
  /** current allowance and balance of the paying token for `owner` (when known) */
  allowance?: bigint; balance?: bigint; at: string;
  /** SWAP-phone: the owner's ETH for the network fee (when known; equal to `balance` when ETH is paid) */
  ethBalance?: bigint;
  /** Mainnet: the same pool quoted for a small reference amount, for the price impact. `self`: the trade is no larger
   *  than the reference, so its own quote is the reference and the impact is too small to measure. */
  ref?: { amountIn: bigint; amountOut: bigint; self?: boolean };
  /** Mainnet: the owner's account has EIP-7702 code: a contract can act for it, including moving what it receives. */
  ownerDelegate?: string;
}

/** The reference size for the price impact (W-trade-ref): a thousandth of the amount, but never below the token's fixed
 *  small size (about 5 USD), so tiny trades of tokens with few decimals still get a quote with enough digits. Capped at
 *  the amount itself: such a trade is its own reference. */
export function refSize(t: Tok, amount: bigint): bigint {
  const r = amount / 1000n > (t.ref ?? 1n) ? amount / 1000n : (t.ref ?? 1n);
  return r < amount ? r : amount;
}

/** Best quote over the pool fee tiers, read through r0's relay. W-trade-easy (8): the owner's allowance, balance and
 *  account code are read in a second, separate request, so no single request holds both the order and the address.
 *  Exact input: the most out for the amount paid. Exact output (intent.out): the least paid for the amount bought; the
 *  returned quote's intent then carries that amount paid. */
export async function getQuote(read: Reader, intent: Intent, owner?: string): Promise<Quote> {
  if (intent.part) throw new Error('Read the balance first (resolvePart).');
  const tin = tok(intent, intent.pay), tout = tok(intent, intent.receive), N = net(intent), exOut = intent.out !== undefined;
  if (exOut && !(intent.out! > 0n)) throw new Error('The amount must be more than zero.');
  const quoteCall = (amount: bigint, fee: number): Call => ({ method: 'eth_call', params: [{ to: N.quoter, data: exOut
    ? encodeFunctionData({ abi: QO, functionName: 'quoteExactOutputSingle', args: [{ tokenIn: tin.address, tokenOut: tout.address, amount, fee, sqrtPriceLimitX96: 0n }] })
    : encodeFunctionData({ abi: Q, functionName: 'quoteExactInputSingle', args: [{ tokenIn: tin.address, tokenOut: tout.address, amountIn: amount, fee, sqrtPriceLimitX96: 0n }] }) }, 'latest'] });
  const decode = (x: unknown): [bigint, bigint] | undefined => {
    if (typeof x !== 'string' || x.length < 10) return undefined; // no pool or no liquidity at this fee
    try {
      const d = (exOut ? decodeFunctionResult({ abi: QO, functionName: 'quoteExactOutputSingle', data: x as `0x${string}` }) : decodeFunctionResult({ abi: Q, functionName: 'quoteExactInputSingle', data: x as `0x${string}` })) as unknown as readonly [bigint, bigint, number, bigint];
      return d[0] > 0n ? [d[0], d[3]] : undefined;
    } catch { return undefined; } // malformed: ignore this tier
  };
  const size = exOut ? intent.out! : intent.amountIn;
  const calls: Call[] = FEES.map((fee) => quoteCall(size, fee));
  calls.push({ method: 'eth_gasPrice', params: [] });
  const main = !N.test, refAmt = refSize(exOut ? tout : tin, size), self = refAmt >= size, refAt = calls.length;
  if (main && !self) calls.push(...FEES.map((fee) => quoteCall(refAmt, fee)));
  const mine: Call[] = [];
  if (owner) {
    if (tin.native) mine.push({ method: 'eth_getBalance', params: [owner, 'latest'] });
    else mine.push(
      { method: 'eth_call', params: [{ to: tin.address, data: encodeFunctionData({ abi: ERC20, functionName: 'allowance', args: [owner as `0x${string}`, N.router] }) }, 'latest'] },
      { method: 'eth_call', params: [{ to: tin.address, data: encodeFunctionData({ abi: ERC20, functionName: 'balanceOf', args: [owner as `0x${string}`] }) }, 'latest'] },
      { method: 'eth_getBalance', params: [owner, 'latest'] }, // SWAP-phone: ETH for the network fee
    );
    if (main) mine.push({ method: 'eth_getCode', params: [owner, 'latest'] });
  }
  const chain = intent.net ?? 'base-sepolia';
  const [r, o] = await Promise.all([read(chain, calls), mine.length ? read(chain, mine) : Promise.resolve([])]);
  let best: { fee: number; v: bigint; gas: bigint } | undefined;
  FEES.forEach((fee, i) => {
    const d = decode(r[i]?.result);
    // exact input: the most received; exact output: the least paid
    if (d && (!best || (exOut ? d[0] < best.v : d[0] > best.v))) best = { fee, v: d[0], gas: d[1] };
  });
  if (!best) throw new Error(`No Uniswap pool on ${N.name} can quote this right now.`);
  const big = (x: unknown) => (typeof x === 'string' && /^0x[0-9a-fA-F]+$/.test(x) ? BigInt(x) : undefined);
  const qi: Intent = exOut ? { ...intent, amountIn: best.v, amount: fmt(best.v, tin.decimals) } : intent;
  const q: Quote = { intent: qi, fee: best.fee, amountOut: exOut ? intent.out! : best.v, gasUnits: best.gas, gasPrice: big(r[FEES.length]?.result), at: new Date().toISOString() };
  if (owner) {
    if (tin.native) q.balance = q.ethBalance = big(o[0]?.result);
    else { q.allowance = big(o[0]?.result); q.balance = big(o[1]?.result); q.ethBalance = big(o[2]?.result); }
  }
  if (main) {
    if (self) q.ref = { amountIn: qi.amountIn, amountOut: q.amountOut, self: true };
    else {
      const d = decode(r[refAt + FEES.indexOf(best.fee as (typeof FEES)[number])]?.result);
      if (d) q.ref = exOut ? { amountIn: d[0], amountOut: refAmt } : { amountIn: refAmt, amountOut: d[0] };
    }
    const code = o[mine.length - 1]?.result;
    if (owner && typeof code === 'string' && /^0xef0100[0-9a-fA-F]{40}$/.test(code)) q.ownerDelegate = '0x' + code.slice(8);
  }
  return q;
}

/** W-trade-chat: turns "half of your USDC" into an exact amount from the owner's balance, read through the relay. The
 *  result is a plain exact-amount intent; the card shows which part it came from. */
export async function resolvePart(read: Reader, intent: Intent, owner?: string): Promise<Intent> {
  if (!intent.part) return intent;
  if (!owner) throw new Error(`Connect a wallet in Account first: "${intent.amount}" is read from its balance.`);
  if (intent.out !== undefined) throw new Error('A part of the balance is paid, not bought.');
  const t = tok(intent, intent.pay), p = intent.part;
  if (!(p.num > 0) || p.num > p.den || !Number.isInteger(p.num) || !Number.isInteger(p.den)) throw new Error('The part must be more than 0% and at most 100%.');
  if (t.native && p.num >= p.den) throw new Error('All of your ETH would leave nothing for the network fee.');
  const [r] = await read(intent.net ?? 'base-sepolia', [t.native ? { method: 'eth_getBalance', params: [owner, 'latest'] }
    : { method: 'eth_call', params: [{ to: t.address, data: encodeFunctionData({ abi: ERC20, functionName: 'balanceOf', args: [owner as `0x${string}`] }) }, 'latest'] }]);
  const x = r?.result;
  if (typeof x !== 'string' || !/^0x[0-9a-fA-F]*$/.test(x)) throw new Error(`Your ${t.symbol} balance could not be read. Nothing was sent.`);
  const bal = x === '0x' ? 0n : BigInt(x), amountIn = (bal * BigInt(p.num)) / BigInt(p.den);
  if (amountIn <= 0n) throw new Error(`This wallet has no ${t.symbol} on ${net(intent).name}. Add some first, or write another amount.`);
  const { part: _p, ...rest } = intent;
  return { ...rest, amountIn, amount: fmt(amountIn, t.decimals), partOf: intent.amount };
}

/** An amount of the token bought, with its symbol. */
export const formatAmount = (q: Quote, v: bigint) => `${fmt(v, tok(q.intent, q.intent.receive).decimals)} ${q.intent.receive}`;

/** How much worse this trade's price is than a small reference trade in the same pool, in basis points (both sides
 *  compared as received per paid, so it works for exact input and exact output). Undefined when the reference quote
 *  is missing. */
export function impactBps(q: Quote): number | undefined {
  if (!q.ref || q.ref.amountOut <= 0n || q.ref.amountIn <= 0n || q.intent.amountIn <= 0n || q.amountOut <= 0n) return undefined;
  if (q.ref.self) return 0;
  // 1 - (out/in) / (refOut/refIn), kept in integers
  const ratio = (q.amountOut * q.ref.amountIn * 10_000n) / (q.intent.amountIn * q.ref.amountOut);
  return Math.max(0, 10_000 - Number(ratio));
}
export const MAX_IMPACT_BPS = 300;

/** Mainnet only: the whole plan run once on a copy of the latest state (eth_simulateV1 through the relay), from the
 *  owner's account. Nothing is signed or sent. Returns what the owner would receive of the token bought, or why it
 *  failed. */
export async function simulatePlan(read: Reader, q: Quote, plan: Plan, owner: string): Promise<{ ok: true; received: bigint } | { ok: false; why: string }> {
  const n = q.intent.net ?? 'base-sepolia', tout = tok(q.intent, q.intent.receive);
  const calls = plan.txs.map((t) => ({ from: owner, to: t.to, data: t.data, ...(t.value ? { value: '0x' + t.value.toString(16) } : {}) }));
  const [r] = await read(n, [{ method: 'eth_simulateV1', params: [{ blockStateCalls: [{ calls }], traceTransfers: true, validation: false }, 'latest'] }]);
  if (!Array.isArray(r?.result)) return { ok: false, why: `the simulation could not run (${String(r?.error ?? 'no answer').slice(0, 80)})` };
  const res = r.result as { status?: string; error?: unknown; logs?: { address: string; topics: string[]; data: string }[] }[];
  const bad = res.findIndex((c) => c?.status !== '0x1');
  // A node may give the reason as text or as { message } (both seen): never "[object Object]".
  const reason = (e: unknown) => String(e && typeof e === 'object' ? (e as { message?: unknown }).message ?? JSON.stringify(e) : e ?? '').slice(0, 80);
  if (bad >= 0) return { ok: false, why: `step ${bad + 1} (${plan.txs[bad]?.what}) would fail${res[bad]?.error ? `: ${reason(res[bad].error)}` : ''}` };
  // ETH moves show as Transfer logs from 0xeeee...eeee when traceTransfers is on.
  const from = tout.native ? '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' : tout.address.toLowerCase(), me = owner.toLowerCase().slice(2);
  const TRANSFER = '0xddf252ad';
  const received = res.flatMap((c) => c.logs ?? []).filter((l) => l.address.toLowerCase() === from && l.topics?.[0]?.startsWith(TRANSFER) && l.topics?.[2]?.toLowerCase().endsWith(me))
    .reduce((a, l) => a + BigInt(l.data && l.data !== '0x' ? l.data : 0), 0n);
  if (received < plan.minOut) return { ok: false, why: `the simulation would deliver ${fmt(received, tout.decimals)} ${tout.symbol} to your account, less than the minimum ${fmt(plan.minOut, tout.decimals)}` };
  return { ok: true, received };
}

export interface Tx { to: string; data: `0x${string}`; value: bigint; what: string }
export interface Plan { txs: Tx[]; minOut: bigint; deadline: bigint; /** the most this plan can take of the paying token */ maxIn: bigint }

/** Exact output: what the plan may pay at most, the quoted amount plus the slippage limit (rounded up). */
export const maxInFor = (q: Quote, slippageBps: number) => q.intent.out === undefined ? q.intent.amountIn : (q.intent.amountIn * BigInt(10_000 + slippageBps) + 9_999n) / 10_000n;

/** Before signing, a fresh plan must not be worse for the user than the card on screen: less received, or more paid. */
export function movedText(fresh: Quote, plan: Plan, shownQ: Quote, shown: Plan): string | undefined {
  if (plan.minOut < shown.minOut) return `you would now get at least ${formatAmount(fresh, plan.minOut)} instead of ${formatAmount(shownQ, shown.minOut)}`;
  if (plan.maxIn > shown.maxIn) { const t = tok(fresh.intent, fresh.intent.pay); return `you would now pay up to ${fmt(plan.maxIn, t.decimals)} ${t.symbol} instead of ${fmt(shown.maxIn, t.decimals)} ${t.symbol}`; }
  return undefined;
}

/** The transactions the user signs, in order: an approval of exactly the amount paid (only when the current allowance is
 *  lower), then the swap. Never an unlimited approval. */
/** builder: mainnet only, and only when the card says so: the swap's data ends with r0's ERC-8021 builder code, which
 *  marks the trade as made through r0. It changes nothing in the trade and r0 takes no fee. */
export function buildPlan(q: Quote, owner: string, slippageBps: number, now = Math.floor(Date.now() / 1000), builder = false): Plan {
  if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > MAX_SLIPPAGE_BPS) throw new Error(`Slippage must be between 0.01% and ${MAX_SLIPPAGE_BPS / 100}%.`);
  if (!/^0x[0-9a-fA-F]{40}$/.test(owner)) throw new Error('No wallet address to receive the tokens.');
  const { intent } = q, tin = tok(intent, intent.pay), tout = tok(intent, intent.receive), N = net(intent), exOut = intent.out !== undefined;
  // Exact input: pay the amount, receive at least the quote minus slippage. Exact output: receive exactly the amount,
  // pay at most the quote plus slippage.
  const minOut = exOut ? intent.out! : (q.amountOut * BigInt(10_000 - slippageBps)) / 10_000n;
  const maxIn = maxInFor(q, slippageBps);
  const deadline = BigInt(now + DEADLINE_SECS);
  const txs: Tx[] = [];
  const approve = !tin.native && (q.allowance ?? 0n) < maxIn;
  if (approve) {
    txs.push({ to: tin.address, value: 0n, what: exOut ? `Approve at most ${fmt(maxIn, tin.decimals)} ${tin.symbol} for the Uniswap router (the most this trade can take)` : `Approve exactly ${fmt(maxIn, tin.decimals)} ${tin.symbol} for the Uniswap router`,
      data: encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [N.router, maxIn] }) });
  }
  const toEth = tout.native, recipient = (toEth ? ADDRESS_THIS : owner) as `0x${string}`;
  const swap = exOut
    ? encodeFunctionData({ abi: ROUTER_ABI, functionName: 'exactOutputSingle', args: [{ tokenIn: tin.address, tokenOut: tout.address, fee: q.fee, recipient, amountOut: minOut, amountInMaximum: maxIn, sqrtPriceLimitX96: 0n }] })
    : encodeFunctionData({ abi: ROUTER_ABI, functionName: 'exactInputSingle', args: [{ tokenIn: tin.address, tokenOut: tout.address, fee: q.fee, recipient, amountIn: intent.amountIn, amountOutMinimum: minOut, sqrtPriceLimitX96: 0n }] });
  const inner = [swap];
  if (toEth) inner.push(encodeFunctionData({ abi: ROUTER_ABI, functionName: 'unwrapWETH9', args: [minOut, owner as `0x${string}`] }));
  // Exact output paid in ETH: the router keeps what the pool did not take until refundETH sends it back, in the same call.
  if (exOut && tin.native) inner.push(encodeFunctionData({ abi: ROUTER_ABI, functionName: 'refundETH' }));
  txs.push({ to: N.router, value: tin.native ? maxIn : 0n,
    what: exOut ? `Swap at most ${fmt(maxIn, tin.decimals)} ${tin.symbol} for exactly ${fmt(minOut, tout.decimals)} ${tout.symbol}${tin.native ? ' (unused ETH comes back in the same transaction)' : ''}` : `Swap ${fmt(intent.amountIn, tin.decimals)} ${tin.symbol} for at least ${fmt(minOut, tout.decimals)} ${tout.symbol}`,
    data: withSuffix(encodeFunctionData({ abi: ROUTER_ABI, functionName: 'multicall', args: [deadline, inner] }), builder && !N.test ? dataSuffix([R0_BUILDER_CODE]) : '') });
  // Exact output: the swap may use less than the approval. Set it back to 0 so no approval is left behind.
  if (approve && exOut) txs.push({ to: tin.address, value: 0n, what: `Set the router's ${tin.symbol} approval back to 0 (what the swap did not use)`,
    data: encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [N.router, 0n] }) });
  return { txs, minOut, deadline, maxIn };
}

/** The trade's size in USDC, for the user's per-trade cap. SEC-swapsrc (S2): it is what the user pays at most, never
 *  what the quote says comes back. USDC paid counts as is. Another token paid is valued with Chainlink's USD prices
 *  (`usd`, from lib/priceCheck.ts) when they are known; the signing path on Base always passes prices read through the
 *  user's own wallet. Without prices (test network, or before the feed answered) the USDC side of the quote is used, as
 *  before; undefined when neither side is USDC. */
export function usdcValue(q: Quote, slippageBps = 0, usd?: Record<string, number>): bigint | undefined {
  const { pay, receive } = q.intent, paid = maxInFor(q, slippageBps);
  if (pay === 'USDC') return paid;
  const N = net(q.intent), p = usd?.[pay];
  if (!N.test && p !== undefined && p > 0) {
    const dec = tok(q.intent, pay).decimals, perUsdc = usd?.USDC && usd.USDC > 0 ? usd.USDC : 1;
    // paid * price / 10^dec in USDC units (6 decimals); the price is kept to 8 digits like the feed
    return (paid * BigInt(Math.round((p / perUsdc) * 1e8)) * 10n ** 6n) / (10n ** BigInt(dec) * 100_000_000n);
  }
  return receive === 'USDC' ? q.amountOut : undefined;
}

/** W-trade-easy (5): the per-trade limit when the user has not set one (Settings, Trades). Not a forced step: an order
 *  above it asks once on the card. */
export const DEFAULT_CAP_USDC = 250;

/** The sentence asking about an order above the limit (or one r0 cannot value in USDC); undefined when it is within. */
export function overLimit(q: Quote, capUsdc: number | undefined, slippageBps: number, usd?: Record<string, number>): string | undefined {
  const cap = capUsdc !== undefined && capUsdc > 0 ? capUsdc : DEFAULT_CAP_USDC;
  const u = usdcValue(q, slippageBps, usd);
  if (u === undefined) return 'Neither side of this order is USDC, so r0 cannot compare it with your per-trade limit.';
  const v = Number(fmt(u, 6));
  return v > cap ? `This order is about ${v.toFixed(2)} USDC, above your per-trade limit of ${cap} USDC (Settings, Trades).` : undefined;
}

/** SEC-swapsrc (S3): what "Allow this order" allowed, kept as the order's value at that moment (UNVALUED for an order
 *  r0 could not value). A new quote of a higher value asks again. */
export const UNVALUED = -1;
export function allowedValue(q: Quote, slippageBps: number, usd?: Record<string, number>): number {
  const u = usdcValue(q, slippageBps, usd);
  return u === undefined ? UNVALUED : Number(fmt(u, 6));
}
export function allowCovers(allowed: number | undefined, q: Quote, slippageBps: number, usd?: Record<string, number>): boolean {
  if (allowed === undefined) return false;
  const v = allowedValue(q, slippageBps, usd);
  // 1% room: the card values the order with r0's relay prices, signing with the wallet's (they may differ that much)
  return v === UNVALUED ? allowed === UNVALUED : allowed !== UNVALUED && v <= allowed * 1.01;
}

/** Everything that stops the swap button, as plain sentences. Empty when the user may sign. `capOk`: the user allowed
 *  this one order above the limit on the card. */
export function blockers(q: Quote, p: { capUsdc?: number; capOk?: boolean; slippageBps: number; walletChainId?: number; ageMs?: number; /** mainnet: the user confirmed the delegation is theirs */ delegateOk?: boolean; sim?: { ok: boolean; why?: string };
  /** W-trade-easy (7), mainnet: the pool against a second price source (lib/priceCheck.ts); undefined while it runs */
  price?: { ok: boolean; text?: string };
  /** SEC-swapsrc: Chainlink USD prices for the per-trade limit (on Base, read through the user's wallet when signing) */
  usd?: Record<string, number>;
  /** SEC-swapsrc (S1), signing on Base: the check through the user's own wallet connection (lib/secondSource.ts). When
   *  `needSecond` is set, a missing or failed check stops the trade. */
  needSecond?: boolean; second?: { ok: boolean; text?: string };
  /** SWAP-phone: a plain wallet (no EIP-5792 batching, so no sponsor or fee in tokens): too little ETH for the fee stops */
  feeCheck?: boolean }): string[] {
  const out: string[] = [], N = net(q.intent);
  const over = overLimit(q, p.capUsdc, p.slippageBps, p.usd);
  if (over && !p.capOk) out.push(over);
  if (p.slippageBps > MAX_SLIPPAGE_BPS) out.push(`Slippage above ${MAX_SLIPPAGE_BPS / 100}% is not allowed.`);
  const need = p.slippageBps >= 1 && p.slippageBps <= MAX_SLIPPAGE_BPS ? maxInFor(q, p.slippageBps) : q.intent.amountIn, pt = tok(q.intent, q.intent.pay);
  if (q.balance !== undefined && q.balance < need) out.push(`Your wallet has ${fmt(q.balance, pt.decimals)} ${q.intent.pay}, less than ${q.intent.out !== undefined ? `${fmt(need, pt.decimals)} (the most this trade can take)` : q.intent.amount}. Add ${q.intent.pay} to it or write a smaller amount.`);
  const gasLow = p.feeCheck ? feeShort(q) : undefined;
  if (gasLow) out.push(gasLow);
  if (p.walletChainId !== undefined && p.walletChainId !== net(q.intent).chainId) out.push(`Your wallet is not on ${net(q.intent).name}; switch it first.`);
  if (N.test && (p.ageMs ?? 0) > 60_000) out.push('The quote is more than a minute old; get a new one.');
  if (!N.test) {
    if ((p.ageMs ?? 0) > 30_000) out.push('The quote is more than 30 seconds old; get a new one.');
    const imp = impactBps(q);
    if (imp === undefined) out.push('The price impact could not be measured, so the trade is not offered.');
    else if (imp > MAX_IMPACT_BPS) out.push(`This trade would move the pool's price by about ${(imp / 100).toFixed(1)}%, above the ${MAX_IMPACT_BPS / 100}% limit. Try a smaller amount.`);
    if (q.ownerDelegate && !p.delegateOk) out.push(`Your account has delegated its code to ${q.ownerDelegate} (EIP-7702). That contract can move what this swap sends you. Confirm below that you set it up yourself.`);
    if (!p.price) out.push('Checking the price against a second source.');
    else if (!p.price.ok) out.push(p.price.text ?? 'Price check: the price could not be compared with a second source. The trade is stopped.');
    if (!p.sim) out.push('Simulating the trade first.');
    else if (!p.sim.ok) out.push(`The simulation says this trade would not work: ${p.sim.why}. Nothing was sent.`);
    if (p.needSecond && !p.second) out.push('Checking the price through your wallet\'s own connection to Base.');
    else if (p.second && !p.second.ok) out.push(p.second.text ?? 'Your wallet\'s own connection to Base could not confirm r0\'s numbers. The trade is stopped.');
  }
  return out;
}

/** W-trade-easy (3): a decimal amount with at most `n` significant digits, from the exact value, rounded down (a
 *  minimum is never shown higher than it is), up (a maximum never lower) or to nearest; trailing zeros dropped. */
export function sig(v: bigint, decimals: number, mode: 'down' | 'near' | 'up' = 'near', n = 5): string {
  if (v <= 0n) return '0';
  const keep = v.toString().length - n;
  let x = v;
  if (keep > 0) {
    const p = 10n ** BigInt(keep), r = v % p;
    x = v - r;
    if (r > 0n && (mode === 'up' || (mode === 'near' && r * 2n >= p))) x += p;
  }
  return fmt(x, decimals);
}

/** The short card (W-trade-easy 3): the big line, the one line under it, the fee and the network. Full numbers are in
 *  cardLines (Details). `ethUsdPrice`: ETH's USD price for the fee (Chainlink on Base), when known. */
export function cardSummary(q: Quote, plan: Plan, ethUsdPrice?: number): { big: string; bound: string; fee: string; net: string } {
  const tin = tok(q.intent, q.intent.pay), tout = tok(q.intent, q.intent.receive), N = net(q.intent), exOut = q.intent.out !== undefined;
  const big = exOut ? `about ${sig(q.intent.amountIn, tin.decimals)} ${tin.symbol} → ${sig(q.amountOut, tout.decimals)} ${tout.symbol}`
    : `${sig(q.intent.amountIn, tin.decimals)} ${tin.symbol} → about ${sig(q.amountOut, tout.decimals)} ${tout.symbol}`;
  const bound = exOut ? `at most ${sig(plan.maxIn, tin.decimals, 'up')} ${tin.symbol}` : `at least ${sig(plan.minOut, tout.decimals, 'down')} ${tout.symbol}`;
  const gas = feeWei(q, plan);
  let fee = 'fee unknown';
  if (gas !== undefined && ethUsdPrice && ethUsdPrice > 0) {
    const usd = (Number(gas) / 1e18) * ethUsdPrice;
    fee = usd < 0.01 ? 'fee under $0.01' : `fee about $${usd < 100 ? usd.toFixed(2) : Math.round(usd).toLocaleString('en-US')}`;
  } else if (gas !== undefined) fee = `fee about ${sig(gas, 18, 'up', 2)} ${N.test ? 'test ' : ''}ETH`;
  return { big, bound, fee, net: N.test ? 'Base Sepolia test' : 'Base' };
}

/** SWAP-phone: the owner's ETH cannot pay the network fee (found on a Base fork with a MetaMask-like wallet: the wallet
 *  greys out Confirm, the user can only reject, and the card then said "You declined"). Stops only when the ETH is
 *  below r0's own fee estimate (after what an ETH-paid order takes), so a wallet with enough is never stopped; see
 *  feeTight for the softer note. */
export function feeShort(q: Quote): string | undefined {
  const t = tok(q.intent, q.intent.pay), N = net(q.intent), fee = feeEstimate(q);
  if (q.ethBalance === undefined || fee === undefined) return undefined;
  const spend = t.native ? q.intent.amountIn : 0n;
  if (q.ethBalance >= spend + fee) return undefined;
  const eth = N.test ? 'test ETH' : 'ETH';
  if (t.native && q.ethBalance >= spend) return `Your wallet has ${sig(q.ethBalance, 18, 'down')} ${eth}: after ${q.intent.amount} ETH for this order, too little is left for the network fee of about ${sig(fee, 18, 'up', 2)} ${eth}. Write a smaller amount. Nothing was sent.`;
  if (t.native) return undefined; // the balance line already says the ETH is short
  return `Your wallet has ${sig(q.ethBalance, 18, 'down')} ${eth} on ${N.name}, too little for the network fee of about ${sig(fee, 18, 'up', 2)} ${eth}. Add a little ${eth} on ${N.name} to this wallet first. Nothing was sent.`;
}
/** SWAP-phone: for a wallet that may pay the fee another way (a smart account: sponsored, or in tokens), never a stop. */
export const FEE_ELSEWHERE_NOTE = (q: Quote) => `This wallet has little or no ${net(q.intent).test ? 'test ETH' : 'ETH'} for the network fee. If it does not pay the fee another way, add a little ETH on ${net(q.intent).name} first.`;
/** SWAP-phone: ETH covers r0's estimate but less than three times it: wallets reserve more than they spend (the
 *  highest fee they would pay), so the wallet may still say the funds are not enough. A note, never a stop. */
export function feeTight(q: Quote): string | undefined {
  const t = tok(q.intent, q.intent.pay), N = net(q.intent), fee = feeEstimate(q);
  if (q.ethBalance === undefined || fee === undefined || feeShort(q)) return undefined;
  const spend = t.native ? q.intent.amountIn : 0n;
  if (q.ethBalance >= spend + 3n * fee) return undefined;
  return `Little ${N.test ? 'test ETH' : 'ETH'} is left for the network fee. If your wallet says the funds are not enough, add a little ETH on ${N.name} first.`;
}
/** The fee of the whole plan before it is built: swap gas plus about 50,000 for an approval when one is needed. */
function feeEstimate(q: Quote): bigint | undefined {
  if (!q.gasPrice) return undefined;
  const t = tok(q.intent, q.intent.pay);
  const approve = !t.native && (q.allowance ?? 0n) < q.intent.amountIn;
  return q.gasPrice * (q.gasUnits + (approve ? 50_000n : 0n));
}
/** The network fee estimate in wei: gas of the swap, plus about 50,000 for an approval when there is one. */
export const feeWei = (q: Quote, plan: Plan) => (q.gasPrice ? q.gasPrice * (q.gasUnits + (plan.txs.length > 1 ? 50_000n : 0n)) : undefined);

/** Card lines: what you pay, receive, price, slippage, fees, route. */
export function cardLines(q: Quote, plan: Plan, slippageBps: number) {
  const tin = tok(q.intent, q.intent.pay), tout = tok(q.intent, q.intent.receive), N = net(q.intent);
  const inF = Number(fmt(q.intent.amountIn, tin.decimals)), outF = Number(fmt(q.amountOut, tout.decimals));
  // Price of the non-USDC side in USDC when there is one, else of what you pay in what you receive.
  const price = tout.symbol === 'USDC' ? `1 ${tin.symbol} = ${(outF / inF).toFixed(2)} USDC` : tin.symbol === 'USDC' ? `1 ${tout.symbol} = ${(inF / outF).toFixed(2)} USDC` : `1 ${tin.symbol} = ${(outF / inF).toPrecision(6)} ${tout.symbol}`;
  const fw = feeWei(q, plan), gasEth = fw === undefined ? undefined : fmt(fw, 18);
  const exOut = q.intent.out !== undefined;
  return [
    ...(exOut ? [
      ['You receive', `exactly ${fmt(q.amountOut, tout.decimals)} ${tout.symbol} (the amount you typed)`],
      ['You pay (quoted)', `${fmt(q.intent.amountIn, tin.decimals)} ${tin.symbol}`],
      ['At most (after slippage)', `${fmt(plan.maxIn, tin.decimals)} ${tin.symbol}${tin.native ? '; unused ETH comes back in the same transaction' : ''}`],
    ] as [string, string][] : [
      ['You pay', `${q.intent.amount} ${tin.symbol}${q.intent.partOf ? ` (${q.intent.partOf}, read from your balance now)` : ''}`],
      ['You receive (quoted)', `${fmt(q.amountOut, tout.decimals)} ${tout.symbol}`],
      ['At least (after slippage)', `${fmt(plan.minOut, tout.decimals)} ${tout.symbol}`],
    ] as [string, string][]),
    ['Price', `${price}${N.test ? ' (test network pool, not a market price)' : ' (this pool, quoted now)'}`],
    ['Slippage limit', `${slippageBps / 100}%`],
    ['Pool fee', `${q.fee / 10_000}% (Uniswap v3)`],
    ...(N.test ? [] : [['Price impact', (() => { const i = impactBps(q); return i === undefined ? 'unknown' : q.ref?.self ? 'too small to measure (this trade is only a few USD)' : `about ${(i / 100).toFixed(2)}%`; })()] as [string, string]]),
    ...(N.test ? [] : [['Tokens', `${tin.symbol} ${tin.native ? '(native ETH)' : tin.address}, ${tout.symbol} ${tout.native ? '(native ETH)' : tout.address}: both on r0's fixed list`] as [string, string]]),
    ['Network fee (estimate)', gasEth ? `about ${Number(gasEth).toPrecision(2)} ${N.test ? 'test ' : ''}ETH` : 'unknown'],
    ['Route', `${tin.symbol} → ${tout.symbol}, one Uniswap v3 pool, router ${N.router}`],
    ['Network', N.name],
    ['Transactions to sign', plan.txs.map((t, i) => `${i + 1}. ${t.what}`).join('; ')],
  ] as [string, string][];
}
