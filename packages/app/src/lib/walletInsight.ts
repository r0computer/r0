// W1: wallet insight. The user gives an address; this device reads public onchain data (Base and Ethereum mainnet,
// read-only) through r0's relay (gateway route /chain/read, Oblivious HTTP), turns it into a plain report and attaches
// it to the message like a document, so it reaches the model only inside the end-to-end encrypted body.
// Nothing here signs or sends. Token names and symbols come from the fixed list below, never from the chain, so a
// token contract cannot put instructions for the model into the report; spenders are shown as addresses only.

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
 *  50,000-block searches far back on Base, but on Ethereum only the newest 10,000 blocks (about 1.4 days). */
export const LOG_WINDOWS: Record<ChainId, { span: number; windows: number }> = { base: { span: 50_000, windows: 8 }, ethereum: { span: 10_000, windows: 1 } };
/** Seconds per block, only to describe the searched period in words. */
const BLOCK_SECS: Record<ChainId, number> = { base: 2, ethereum: 12 };
const MAX_APPROVALS = 20;

export const APPROVAL_TOPIC = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925';
const UNLIMITED = 2n ** 128n; // MaxUint256 and the usual "infinite" values are far above this

export type Call = { method: string; params: unknown[] };
export type Reader = (chain: ChainId, calls: Call[]) => Promise<{ result?: unknown; error?: string }[]>;

/** Checks an address typed or pasted by the user. Mixed case must match the EIP-55 checksum. Throws a plain sentence. */
export async function parseAddress(text: string): Promise<`0x${string}`> {
  const t = text.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(t)) throw new Error('Enter an address: 0x followed by 40 hexadecimal characters.');
  const { getAddress } = await import('viem');
  const sum = getAddress(t.toLowerCase());
  if (t !== t.toLowerCase() && t !== t.toUpperCase().replace(/^0X/, '0x') && t !== sum) throw new Error('This address has a typo: its upper and lower case letters do not match its checksum.');
  return sum as `0x${string}`;
}

const pad32 = (hex: string) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0');
const big = (x: unknown): bigint => (typeof x === 'string' && /^0x[0-9a-fA-F]*$/.test(x) && x.length > 2 ? BigInt(x.length > 66 ? x.slice(0, 66) : x) : 0n);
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

export interface Approval { token: string; tokenName: string; decimals: number; spender: string; amount?: bigint; unlimited: boolean; spenderIsContract: boolean; active: boolean }
export interface ChainReport {
  chain: ChainId; ok: boolean; error?: string; block?: bigint; native?: bigint; nonce?: bigint; isContract?: boolean;
  /** EIP-7702: a key account whose code points to a contract that can act for it. */ delegate?: string;
  tokens: { symbol: string; amount: bigint; decimals: number }[];
  approvals: Approval[]; approvalsSearched: number; approvalsPartial: boolean;
}
export interface Insight { address: string; readAt: string; chains: ChainReport[]; risks: string[]; /** W4: verified names, by lower-case address */ names?: Record<string, import('./names.ts').Name>; /** W5: the user's own labels */ labels?: Record<string, string> }

async function readChain(read: Reader, chain: ChainId, owner: string): Promise<ChainReport> {
  const rep: ChainReport = { chain, ok: false, tokens: [], approvals: [], approvalsSearched: 0, approvalsPartial: false };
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
  rep.block = big(r1[0].result); rep.native = big(r1[1].result); rep.nonce = big(r1[2].result);
  const code = typeof r1[3].result === 'string' ? r1[3].result.toLowerCase() : '0x';
  const d = /^0xef0100([0-9a-f]{40})$/.exec(code);
  if (d) rep.delegate = '0x' + d[1]; else rep.isContract = code.length > 2;
  toks.forEach((t, i) => { const v = big(r1[4 + i]?.result); if (v > 0n) rep.tokens.push({ symbol: t.symbol, amount: v, decimals: t.decimals }); });

  // ERC-20 approvals this address gave on the listed tokens in the searched windows.
  const logCalls: Call[] = [];
  const { span, windows } = LOG_WINDOWS[chain];
  for (let w = 0; w < windows; w++) {
    const to = rep.block - BigInt(w * span); const from = to - BigInt(span - 1);
    if (to < 0n) break;
    logCalls.push({ method: 'eth_getLogs', params: [{ fromBlock: '0x' + (from < 0n ? 0n : from).toString(16), toBlock: '0x' + to.toString(16), address: toks.map((t) => t.address), topics: [APPROVAL_TOPIC, '0x' + pad32(owner)] }] });
  }
  let logs: any[] = [];
  try {
    const r2 = await read(chain, logCalls);
    r2.forEach((x) => { if (Array.isArray(x.result)) { rep.approvalsSearched++; logs.push(...x.result); } else rep.approvalsPartial = true; });
  } catch { rep.approvalsPartial = true; }
  // Newest first; one entry per (token, spender, kind).
  logs = logs.filter((l) => l && typeof l.address === 'string' && Array.isArray(l.topics)).sort((a, b) => Number(big(b.blockNumber) - big(a.blockNumber)));
  const seen = new Map<string, Approval>();
  for (const l of logs) {
    if (l.topics[0] !== APPROVAL_TOPIC || l.topics.length !== 3 || typeof l.topics[2] !== 'string') continue;
    const token = String(l.address).toLowerCase(), spender = addrFromTopic(l.topics[2]);
    const known = toks.find((t) => t.address.toLowerCase() === token);
    if (!known) continue; // only the listed tokens were asked for
    const key = `${token}:${spender}`;
    if (seen.has(key) || seen.size >= MAX_APPROVALS) continue;
    seen.set(key, { token, tokenName: known.symbol, decimals: known.decimals, spender, unlimited: false, spenderIsContract: false, active: false });
  }
  const list = [...seen.values()];
  if (list.length) {
    // The current state, not the logged one: an approval may have been lowered or revoked since.
    const calls: Call[] = list.flatMap((a) => [
      { method: 'eth_call', params: [{ to: a.token, data: '0xdd62ed3e' + pad32(owner) + pad32(a.spender) }, 'latest'] },
      { method: 'eth_getCode', params: [a.spender, 'latest'] },
    ]);
    try {
      const r3 = await read(chain, calls);
      list.forEach((a, i) => {
        const v = big(r3[2 * i]?.result);
        a.amount = v; a.unlimited = v >= UNLIMITED; a.active = v > 0n;
        const code = r3[2 * i + 1]?.result;
        a.spenderIsContract = typeof code === 'string' && code.length > 2;
      });
    } catch { rep.approvalsPartial = true; }
  }
  rep.approvals = list;
  return rep;
}

/** Local checks, written as plain sentences. The model gets them too, as hints, not as conclusions. */
export function risksOf(chains: ChainReport[]): string[] {
  const out: string[] = [];
  for (const c of chains) {
    if (!c.ok) continue;
    const n = CHAIN_NAME[c.chain];
    for (const a of c.approvals.filter((x) => x.active)) {
      if (!a.spenderIsContract) out.push(`${n}: ${short(a.spender)} may move your ${a.tokenName} and is a plain address, not a contract. Approvals to plain addresses are a common sign of a phishing signature.`);
      else if (a.unlimited) out.push(`${n}: unlimited ${a.tokenName} approval to ${short(a.spender)}. If that contract is compromised it can take all of this token.`);
    }
    if (c.delegate) out.push(`${n}: this key account has delegated to the contract ${short(c.delegate)} (EIP-7702), which can act for it, including moving its funds. Make sure you set this up yourself; a delegation signed on a phishing site is a known way to drain an account.`);
    if (c.isContract) out.push(`${n}: this address is a contract (for example a smart wallet or a multisig), not a plain key account.`);
  }
  return out;
}

export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export async function gatherInsight(read: Reader, address: string, chains: ChainId[] = ['base', 'ethereum']): Promise<Insight> {
  const reps = await Promise.all(chains.map((c) => readChain(read, c, address)));
  // W4: names (Basename / ENS, checked both ways) for the address and the spenders, through the same reader.
  const { lookupNames } = await import('./names.ts');
  const names = await lookupNames(read, [address, ...reps.flatMap((c) => c.approvals.map((a) => a.spender))]).catch(() => ({}));
  return { address, readAt: new Date().toISOString(), chains: reps, risks: risksOf(reps), names };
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
    if (!c.ok) { L.push(`Not read: ${c.error ?? 'no answer'}.`, ''); continue; }
    L.push(`Block: ${c.block}`, `Account type: ${c.delegate ? `plain key account (EOA) with an EIP-7702 delegation to ${c.delegate}` : c.isContract ? 'contract' : 'plain key account (EOA)'}`,
      `ETH balance: ${formatUnits(c.native!, 18)} ETH`, `Transactions sent (nonce): ${c.nonce}`);
    L.push(c.tokens.length ? `Token balances: ${c.tokens.map((t) => `${formatUnits(t.amount, t.decimals)} ${t.symbol}`).join(', ')}` : `Token balances: none of ${TOKENS[c.chain].map((t) => t.symbol).join(', ')}`);
    const blocks = c.approvalsSearched * LOG_WINDOWS[c.chain].span, hours = Math.round(blocks * BLOCK_SECS[c.chain] / 3600);
    L.push(`Approvals of the listed tokens given by this address in the last ${blocks.toLocaleString('en')} blocks (about ${hours >= 48 ? Math.round(hours / 24) + ' days' : hours + ' hours'})${c.approvalsPartial ? ' (the search was incomplete: some blocks could not be read)' : ''}; older approvals were not searched:`);
    if (!c.approvals.length) L.push('- none found');
    for (const a of c.approvals) {
      const amount = a.unlimited ? 'unlimited' : a.amount !== undefined ? `${formatUnits(a.amount, a.decimals)} ${a.tokenName}` : 'unknown';
      L.push(`- ${a.tokenName} (${a.token}) -> spender ${a.spender}${nm(a.spender)} (${a.spenderIsContract ? 'contract' : 'plain address'}): ${a.active ? 'still active, ' + amount : 'no longer active (revoked or used up)'}`);
    }
    L.push('');
  }
  L.push('## Checks made on the device');
  L.push(...(x.risks.length ? x.risks.map((r) => '- ' + r) : ['- nothing flagged']));
  return L.join('\n');
}

/** The question put in the message box when it is empty (the user can change it before sending). */
export const DEFAULT_QUESTION = 'Explain this wallet in plain words: balances, activity, approvals and risks. No buy or sell advice.';

/** One-line summary for the attachment chip. */
export function insightSummary(x: Insight): string {
  const ok = x.chains.filter((c) => c.ok).map((c) => CHAIN_NAME[c.chain]);
  const appr = x.chains.reduce((n, c) => n + c.approvals.filter((a) => a.active).length, 0);
  return [ok.length ? ok.join(' + ') : 'no chain answered', `${appr} active approval${appr === 1 ? '' : 's'} found`, x.risks.length ? `${x.risks.length} flag${x.risks.length === 1 ? '' : 's'}` : 'nothing flagged'].join(' · ');
}

/** Reads through r0's relay (Oblivious HTTP): the gateway route forwards only read methods to a public node. */
export function relayReader(cfg: import('./api.ts').Config): Reader {
  return async (chain, calls) => {
    const [{ ohttpJson }, { ohttp }] = await Promise.all([import('../../../attest/src/client.ts'), import('./api.ts')]);
    const r = await ohttpJson<{ results?: { result?: unknown; error?: string }[]; error?: string }>(ohttp(cfg), 'POST', '/chain/read', { chain, calls });
    if (r.status !== 200 || !Array.isArray(r.data?.results)) throw new Error(r.data?.error ?? `the relay answered ${r.status}`);
    return r.data.results;
  };
}
