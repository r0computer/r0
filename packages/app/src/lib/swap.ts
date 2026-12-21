// W7: swap from chat, Base Sepolia (test network) only. The user writes what to swap ("buy 100 USDC of ETH"); this
// device reads the amount and tokens from the user's own words (never from the model), gets a quote from Uniswap v3 on
// Base Sepolia through r0's relay, and builds the transactions for a confirmation card. The user signs and sends each
// transaction in their own wallet; r0 and the model never sign, never send, never pick an amount and give no buy or sell
// advice. Hard limits: Base Sepolia only, ETH and USDC only (anything else is refused), a per-trade cap the user sets,
// exact-amount approvals only, at most 3% slippage.
import { decodeFunctionResult, encodeFunctionData, parseAbi, parseUnits, formatUnits as fmt } from 'viem';

export const CHAIN_ID = 84532;
export const NETWORK = 'Base Sepolia (test network)';
/** Uniswap v3 on Base Sepolia; checked live 2026-12-20 (code at each address, USDC/WETH pools with liquidity). */
export const UNI = {
  quoter: '0xC5290058841028F1614F3A6F0F5816cAd0df5E27',
  router: '0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4',
} as const;
export const TOKENS = {
  ETH: { symbol: 'ETH', address: '0x4200000000000000000000000000000000000006', decimals: 18, native: true }, // paid as WETH by the router
  USDC: { symbol: 'USDC', address: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', decimals: 6, native: false },
} as const;
export type Sym = keyof typeof TOKENS;
export const FEES = [100, 500, 3000, 10000] as const;
export const DEFAULT_SLIPPAGE_BPS = 50;
export const MAX_SLIPPAGE_BPS = 300;
/** SwapRouter02's "this contract" recipient: the router keeps WETH so it can unwrap it to ETH in the same call. */
const ADDRESS_THIS = '0x0000000000000000000000000000000000000002';
const DEADLINE_SECS = 20 * 60;

export interface Intent { pay: Sym; receive: Sym; amount: string; amountIn: bigint }
export type ParseResult = { intent: Intent } | { error: string } | undefined;

const SYM = (s: string): Sym | 'unknown' => { const u = s.toUpperCase(); return u === 'ETH' ? 'ETH' : u === 'USDC' ? 'USDC' : 'unknown'; };

/** "1,000": a comma before exactly three digits can be a thousands mark or a decimal comma. */
export const thousands = (s: string) => /^[1-9]\d{0,2},\d{3}$/.test(s.trim());

/** Reads a swap from the user's own words. Undefined when the text is not a swap request. Amounts must be written as
 *  numbers by the user: "all", "half", "max" or an amount the model suggested are never used. */
export function parseIntent(text: string): ParseResult {
  const t = text.trim().replace(/\s+/g, ' ').replace(/[.!]$/, '');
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
    const pay = SYM(a), receive = SYM(b);
    if (pay === 'unknown' || receive === 'unknown') return { error: `Only ETH and USDC on ${NETWORK} can be swapped here. Other tokens are refused, so an unknown or look-alike token can never be bought by mistake.` };
    if (pay === receive) return { error: 'Pick two different tokens.' };
    const dec = TOKENS[pay].decimals;
    // "1,000" is a thousand to some and one to others: never guess an amount.
    if (thousands(amount)) return { error: `"${amount}" can mean ${amount.replace(',', '')} or ${amount.replace(',', '.')}. Write it without the comma.` };
    const clean = amount.replace(',', '.');
    if ((clean.split('.')[1] ?? '').length > dec) return { error: `${pay} has ${dec} decimals; use fewer digits after the point.` };
    const amountIn = parseUnits(clean, dec);
    if (amountIn <= 0n) return { error: 'The amount must be more than zero.' };
    return { intent: { pay, receive, amount: clean, amountIn } };
  }
  // "buy 0.1 ETH with USDC": the user named what to receive, not what to pay. Only exact amounts in are supported.
  if (new RegExp(`^(?:please )?buy ${N} ${W} (?:with|for|using) ${W}$`, 'i').test(t)) return { error: 'Say how much you pay, for example "buy ETH with 100 USDC" or "swap 0.01 ETH to USDC".' };
  return undefined;
}

export type Call = { method: string; params: unknown[] };
export type Reader = (chain: 'base-sepolia', calls: Call[]) => Promise<{ result?: unknown; error?: string }[]>;

const Q = parseAbi(['function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160 sqrtPriceX96After,uint32 initializedTicksCrossed,uint256 gasEstimate)']);
const ERC20 = parseAbi(['function approve(address spender,uint256 amount)', 'function allowance(address owner,address spender) view returns (uint256)', 'function balanceOf(address) view returns (uint256)']);
export const ROUTER_ABI = parseAbi([
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256 amountOut)',
  'function unwrapWETH9(uint256 amountMinimum,address recipient) payable',
  'function multicall(uint256 deadline,bytes[] data) payable returns (bytes[])',
]);

export interface Quote {
  intent: Intent; fee: number; amountOut: bigint; gasUnits: bigint; gasPrice?: bigint;
  /** current allowance and balance of the paying token for `owner` (when known) */
  allowance?: bigint; balance?: bigint; at: string;
}

/** Best quote over the pool fee tiers, read through r0's relay in one trip (plus the owner's allowance and balance). */
export async function getQuote(read: Reader, intent: Intent, owner?: string): Promise<Quote> {
  const tin = TOKENS[intent.pay], tout = TOKENS[intent.receive];
  const calls: Call[] = FEES.map((fee) => ({ method: 'eth_call', params: [{ to: UNI.quoter, data: encodeFunctionData({ abi: Q, functionName: 'quoteExactInputSingle', args: [{ tokenIn: tin.address, tokenOut: tout.address, amountIn: intent.amountIn, fee, sqrtPriceLimitX96: 0n }] }) }, 'latest'] }));
  calls.push({ method: 'eth_gasPrice', params: [] });
  if (owner) {
    if (tin.native) calls.push({ method: 'eth_getBalance', params: [owner, 'latest'] });
    else calls.push(
      { method: 'eth_call', params: [{ to: tin.address, data: encodeFunctionData({ abi: ERC20, functionName: 'allowance', args: [owner as `0x${string}`, UNI.router] }) }, 'latest'] },
      { method: 'eth_call', params: [{ to: tin.address, data: encodeFunctionData({ abi: ERC20, functionName: 'balanceOf', args: [owner as `0x${string}`] }) }, 'latest'] },
    );
  }
  const r = await read('base-sepolia', calls);
  let best: { fee: number; out: bigint; gas: bigint } | undefined;
  FEES.forEach((fee, i) => {
    const x = r[i]?.result;
    if (typeof x !== 'string' || x.length < 10) return; // no pool or no liquidity at this fee
    try {
      const [out, , , gas] = decodeFunctionResult({ abi: Q, functionName: 'quoteExactInputSingle', data: x as `0x${string}` }) as readonly [bigint, bigint, number, bigint];
      if (out > 0n && (!best || out > best.out)) best = { fee, out, gas };
    } catch { /* malformed: ignore this tier */ }
  });
  if (!best) throw new Error(`No Uniswap pool on ${NETWORK} can quote this right now.`);
  const big = (x: unknown) => (typeof x === 'string' && /^0x[0-9a-fA-F]+$/.test(x) ? BigInt(x) : undefined);
  const q: Quote = { intent, fee: best.fee, amountOut: best.out, gasUnits: best.gas, gasPrice: big(r[FEES.length]?.result), at: new Date().toISOString() };
  if (owner) {
    const k = FEES.length + 1;
    if (tin.native) q.balance = big(r[k]?.result);
    else { q.allowance = big(r[k]?.result); q.balance = big(r[k + 1]?.result); }
  }
  return q;
}

export interface Tx { to: string; data: `0x${string}`; value: bigint; what: string }
export interface Plan { txs: Tx[]; minOut: bigint; deadline: bigint }

/** The transactions the user signs, in order: an approval of exactly the amount paid (only when the current allowance is
 *  lower), then the swap. Never an unlimited approval. */
export function buildPlan(q: Quote, owner: string, slippageBps: number, now = Math.floor(Date.now() / 1000)): Plan {
  if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > MAX_SLIPPAGE_BPS) throw new Error(`Slippage must be between 0.01% and ${MAX_SLIPPAGE_BPS / 100}%.`);
  if (!/^0x[0-9a-fA-F]{40}$/.test(owner)) throw new Error('No wallet address to receive the tokens.');
  const { intent } = q, tin = TOKENS[intent.pay], tout = TOKENS[intent.receive];
  const minOut = (q.amountOut * BigInt(10_000 - slippageBps)) / 10_000n;
  const deadline = BigInt(now + DEADLINE_SECS);
  const txs: Tx[] = [];
  if (!tin.native && (q.allowance ?? 0n) < intent.amountIn) {
    txs.push({ to: tin.address, value: 0n, what: `Approve exactly ${fmt(intent.amountIn, tin.decimals)} ${tin.symbol} for the Uniswap router`,
      data: encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [UNI.router, intent.amountIn] }) });
  }
  const toEth = tout.native;
  const swap = encodeFunctionData({ abi: ROUTER_ABI, functionName: 'exactInputSingle', args: [{ tokenIn: tin.address, tokenOut: tout.address, fee: q.fee, recipient: (toEth ? ADDRESS_THIS : owner) as `0x${string}`, amountIn: intent.amountIn, amountOutMinimum: minOut, sqrtPriceLimitX96: 0n }] });
  const inner = toEth ? [swap, encodeFunctionData({ abi: ROUTER_ABI, functionName: 'unwrapWETH9', args: [minOut, owner as `0x${string}`] })] : [swap];
  txs.push({ to: UNI.router, value: tin.native ? intent.amountIn : 0n, what: `Swap ${fmt(intent.amountIn, tin.decimals)} ${tin.symbol} for at least ${fmt(minOut, tout.decimals)} ${tout.symbol}`,
    data: encodeFunctionData({ abi: ROUTER_ABI, functionName: 'multicall', args: [deadline, inner] }) });
  return { txs, minOut, deadline };
}

/** The trade's size in USDC, for the user's per-trade cap (the USDC side of the trade). */
export const usdcValue = (q: Quote) => (q.intent.pay === 'USDC' ? q.intent.amountIn : q.amountOut);

/** Everything that stops the swap button, as plain sentences. Empty when the user may sign. */
export function blockers(q: Quote, p: { capUsdc?: number; slippageBps: number; walletChainId?: number; ageMs?: number }): string[] {
  const out: string[] = [];
  const v = Number(fmt(usdcValue(q), 6));
  if (p.capUsdc === undefined || !(p.capUsdc > 0)) out.push('Set your per-trade limit first.');
  else if (v > p.capUsdc) out.push(`This trade is about ${v.toFixed(2)} USDC, above your per-trade limit of ${p.capUsdc} USDC.`);
  if (p.slippageBps > MAX_SLIPPAGE_BPS) out.push(`Slippage above ${MAX_SLIPPAGE_BPS / 100}% is not allowed.`);
  if (q.balance !== undefined && q.balance < q.intent.amountIn) out.push(`Your wallet has ${fmt(q.balance, TOKENS[q.intent.pay].decimals)} ${q.intent.pay}, less than ${q.intent.amount}.`);
  if (p.walletChainId !== undefined && p.walletChainId !== CHAIN_ID) out.push(`Your wallet is not on ${NETWORK}; switch it first.`);
  if ((p.ageMs ?? 0) > 60_000) out.push('The quote is more than a minute old; get a new one.');
  return out;
}

/** Card lines: what you pay, receive, price, slippage, fees, route. */
export function cardLines(q: Quote, plan: Plan, slippageBps: number) {
  const tin = TOKENS[q.intent.pay], tout = TOKENS[q.intent.receive];
  const inF = Number(fmt(q.intent.amountIn, tin.decimals)), outF = Number(fmt(q.amountOut, tout.decimals));
  const ethPrice = q.intent.pay === 'ETH' ? outF / inF : inF / outF;
  const gasEth = q.gasPrice ? fmt(q.gasPrice * (q.gasUnits + (plan.txs.length > 1 ? 50_000n : 0n)), 18) : undefined;
  return [
    ['You pay', `${q.intent.amount} ${tin.symbol}`],
    ['You receive (quoted)', `${fmt(q.amountOut, tout.decimals)} ${tout.symbol}`],
    ['At least (after slippage)', `${fmt(plan.minOut, tout.decimals)} ${tout.symbol}`],
    ['Price', `1 ETH = ${ethPrice.toFixed(2)} USDC (test network pool, not a market price)`],
    ['Slippage limit', `${slippageBps / 100}%`],
    ['Pool fee', `${q.fee / 10_000}% (Uniswap v3)`],
    ['Network fee (estimate)', gasEth ? `about ${Number(gasEth).toPrecision(2)} test ETH` : 'unknown'],
    ['Route', `${tin.symbol} -> ${tout.symbol}, one Uniswap v3 pool, router ${UNI.router}`],
    ['Network', NETWORK],
    ['Transactions to sign', plan.txs.map((t, i) => `${i + 1}. ${t.what}`).join('; ')],
  ] as [string, string][];
}
