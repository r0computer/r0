// LCARD v2: what a launch card reads from Base, on the viewer's device, through r0's relay (lib/chainRelay.ts): when the
// token was created and by whom, who administers it, and the facts a plan can be compared with. Every line says where
// it was read; what cannot be read is "unknown", never guessed. Nothing here rates a token.
import { decodeFunctionResult, encodeFunctionData, hashMessage, parseAbi, recoverMessageAddress, type Hex } from 'viem';
import type { Reader } from './walletInsight.ts';
import { signText, NOTHING_PROMISED, type Plan } from '../../../attest/src/launchCard.ts';

/** How far back the creation search goes. The public Base node behind the relay keeps state for at least 5 million
 *  blocks (measured 2026-12-24; older reads need an archive key); 4 million blocks is about 92 days. */
export const WINDOW_BLOCKS = 4_000_000;
const PROBES = 9;
const ABI = parseAbi([
  'function name() view returns (string)', 'function symbol() view returns (string)', 'function decimals() view returns (uint8)',
  'function totalSupply() view returns (uint256)', 'function balanceOf(address) view returns (uint256)',
  'function owner() view returns (address)', 'function admin() view returns (address)', 'function originalAdmin() view returns (address)',
  'function imageUrl() view returns (string)', 'function image() view returns (string)', 'function metadata() view returns (string)',
  'function contractURI() view returns (string)', 'function isValidSignature(bytes32,bytes) view returns (bytes4)',
]);
const enc = (fn: string, args: unknown[] = []) => encodeFunctionData({ abi: ABI, functionName: fn as any, args } as any);
function dec<T>(fn: string, data: unknown): T | undefined {
  if (typeof data !== 'string' || data === '0x') return undefined;
  try { return decodeFunctionResult({ abi: ABI, functionName: fn as any, data: data as Hex }) as T; } catch { return undefined; }
}
const hex = (n: number) => '0x' + n.toString(16);
/** Where the plan says the creator's tokens sit: the named addresses (or the launch wallet), and the lock address. */
export const shareAddrs = (p: Plan) => (p.shareAt.length ? p.shareAt : [p.wallet]);
export const holdersOf = (p: Plan) => [...new Set([...shareAddrs(p), ...(p.lockAt ? [p.lockAt] : [])])];
const ZERO = '0x0000000000000000000000000000000000000000';
const lc = (a: string) => a.toLowerCase();

export interface Created { block: number; time: number; deployer?: string }
export interface ChainFacts {
  token: string; block: number; time: number; code: boolean;
  name?: string; symbol?: string; decimals?: number; supply?: bigint;
  /** who can act for the token, by the getter that named them */
  admins: { role: string; address: string }[];
  /** creation block, or "existed before" the oldest block the node keeps (time of that block) */
  created?: Created | { before: number }; createdWhy?: string;
  image?: string; imageFrom?: string; links?: string[]; linksFrom?: string;
  balances: Record<string, bigint>;
}

async function one(read: Reader, method: string, params: unknown[]): Promise<unknown> {
  const [r] = await read('base', [{ method, params }]);
  if (!r || r.error !== undefined) throw new Error(r?.error ?? 'no answer');
  return r.result;
}

/** The first block that has code at `token`, searched in `WINDOW_BLOCKS` before `head` (about 7 rounds of 9 reads). */
export async function findCreation(read: Reader, token: string, head: number): Promise<Created | { before: number }> {
  const code = (r: { result?: unknown; error?: string }) => {
    if (r.error !== undefined) throw new Error(r.error);
    return typeof r.result === 'string' && r.result !== '0x';
  };
  let lo = Math.max(0, head - WINDOW_BLOCKS), hi = head;
  const [atLo] = await read('base', [{ method: 'eth_getCode', params: [token, hex(lo)] }]);
  if (code(atLo)) {
    const b = await one(read, 'eth_getBlockByNumber', [hex(lo), false]) as { timestamp?: string };
    return { before: Number(b?.timestamp ?? 0) };
  }
  while (hi - lo > 1) {
    const step = (hi - lo) / (PROBES + 1);
    const pts = [...new Set([...Array(PROBES).keys()].map((i) => Math.floor(lo + step * (i + 1))).filter((x) => x > lo && x < hi))];
    if (!pts.length) break;
    const rs = await read('base', pts.map((b) => ({ method: 'eth_getCode', params: [token, hex(b)] })));
    const first = pts.findIndex((_, i) => code(rs[i] ?? { error: 'no answer' }));
    if (first < 0) lo = pts.at(-1)!;
    else { hi = pts[first]; if (first > 0) lo = pts[first - 1]; }
  }
  const [blk, logs] = await read('base', [
    { method: 'eth_getBlockByNumber', params: [hex(hi), false] },
    { method: 'eth_getLogs', params: [{ fromBlock: hex(hi), toBlock: hex(hi), address: token }] },
  ]);
  const time = Number((blk?.result as any)?.timestamp ?? NaN);
  if (!Number.isFinite(time)) throw new Error(blk?.error ?? 'the creation block could not be read');
  // The deployer: who sent the transaction that made the token's first event. A token made without an event in its
  // first block (rare) has no deployer here; its admin can still sign.
  const tx = Array.isArray(logs?.result) ? (logs.result[0] as any)?.transactionHash : undefined;
  let deployer: string | undefined;
  if (typeof tx === 'string' && /^0x[0-9a-fA-F]{64}$/.test(tx)) {
    const t = await one(read, 'eth_getTransactionByHash', [tx]).catch(() => undefined) as { from?: string } | undefined;
    if (typeof t?.from === 'string' && /^0x[0-9a-fA-F]{40}$/.test(t.from)) deployer = lc(t.from);
  }
  return { block: hi, time, ...(deployer ? { deployer } : {}) };
}

/** Text from a token is hostile: plain characters only, short. */
const plain = (s: unknown, max = 300) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u2028\u2029]/g, '').slice(0, max) : undefined);

/** https links inside a token's own JSON metadata (a few levels deep, at most 20). */
function linksIn(x: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 4 || out.length >= 20) return out;
  if (typeof x === 'string') { if (/^https:\/\/[^\s<>"'`\\]{1,290}$/.test(x)) out.push(x); }
  else if (Array.isArray(x)) for (const y of x.slice(0, 40)) linksIn(y, out, depth + 1);
  else if (x && typeof x === 'object') for (const v of Object.values(x).slice(0, 40)) linksIn(v, out, depth + 1);
  return out;
}
function jsonOf(s: string | undefined): unknown {
  if (!s || s.length > 20_000) return undefined;
  let t = s;
  if (s.startsWith('data:application/json;base64,')) { try { t = atob(s.slice(29)); } catch { return undefined; } }
  else if (s.startsWith('data:application/json,')) { try { t = decodeURIComponent(s.slice(22)); } catch { return undefined; } }
  try { return JSON.parse(t); } catch { return undefined; }
}

/** Reads the token's public facts and the balances of the plan's addresses at the latest block. */
export async function readToken(read: Reader, token: string, plan: Plan): Promise<ChainFacts> {
  const t = lc(token);
  const holders = holdersOf(plan);
  const getters = ['name', 'symbol', 'decimals', 'totalSupply', 'owner', 'admin', 'originalAdmin', 'imageUrl', 'image', 'metadata', 'contractURI'];
  const rs = await read('base', [
    { method: 'eth_blockNumber', params: [] }, { method: 'eth_getCode', params: [t, 'latest'] },
    ...getters.map((fn) => ({ method: 'eth_call', params: [{ to: t, data: enc(fn) }, 'latest'] })),
    ...holders.map((a) => ({ method: 'eth_call', params: [{ to: t, data: enc('balanceOf', [a]) }, 'latest'] })),
  ]);
  const head = Number(rs[0]?.result ?? NaN);
  if (!Number.isFinite(head)) throw new Error(rs[0]?.error ?? 'Base could not be read');
  const code = typeof rs[1]?.result === 'string' && rs[1].result !== '0x';
  const v = (fn: string) => dec<any>(fn, rs[2 + getters.indexOf(fn)]?.result);
  const f: ChainFacts = { token: t, block: head, time: 0, code, admins: [], balances: {} };
  const blk = await one(read, 'eth_getBlockByNumber', [hex(head), false]).catch(() => undefined) as { timestamp?: string } | undefined;
  f.time = Number(blk?.timestamp ?? 0);
  if (!code) return f;
  f.name = plain(v('name'), 200); f.symbol = plain(v('symbol'), 64);
  const d = v('decimals'); if (typeof d === 'number' && d <= 36) f.decimals = d;
  const s = v('totalSupply'); if (typeof s === 'bigint') f.supply = s;
  for (const role of ['owner', 'admin', 'originalAdmin']) { const a = v(role); if (typeof a === 'string' && lc(a) !== ZERO) f.admins.push({ role, address: lc(a) }); }
  const meta = plain(v('metadata'), 20_000), uri = plain(v('contractURI'), 20_000), mj = jsonOf(meta), uj = jsonOf(uri) as any;
  const img = plain(v('imageUrl')) || plain(v('image'));
  if (img) { f.image = img; f.imageFrom = v('imageUrl') ? 'imageUrl()' : 'image()'; }
  else if (typeof uj?.image === 'string') { f.image = plain(uj.image); f.imageFrom = 'contractURI() (inline JSON)'; }
  const found = [...linksIn(mj), ...linksIn(uj)].filter((l) => l !== f.image && !l.includes('#/lc/'));
  if (mj !== undefined || uj !== undefined) { f.links = [...new Set(found)]; f.linksFrom = [mj !== undefined && 'metadata()', uj !== undefined && 'contractURI() (inline JSON)'].filter(Boolean).join(' and '); }
  holders.forEach((a, i) => { const b = dec<bigint>('balanceOf', rs[2 + getters.length + i]?.result); if (typeof b === 'bigint') f.balances[a] = b; });
  try { f.created = await findCreation(read, t, head); } catch (e: any) { f.createdWhy = String(e?.message ?? e).slice(0, 160); }
  return f;
}

/** Who signed the card's token line: the plan's wallet, as an ordinary key (EIP-191) or as a smart wallet (ERC-1271,
 *  deployed wallets only). */
/** The ordinary (EOA) account that signed a text message, lower case, or undefined when it is not such a signature. */
export async function messageSigner(message: string, sig: string): Promise<string | undefined> {
  if (!/^0x[0-9a-fA-F]{130}$/.test(sig)) return undefined;
  try { return lc(await recoverMessageAddress({ message, signature: sig as Hex })); } catch { return undefined; }
}
export async function signedByPlanWallet(read: Reader, plan: Plan, token: string, planReceipt: string, sig: string): Promise<{ ok: boolean; how?: string; why?: string }> {
  const message = signText(token, planReceipt);
  if (/^0x[0-9a-fA-F]{130}$/.test(sig)) {
    try { if (lc(await recoverMessageAddress({ message, signature: sig as Hex })) === plan.wallet) return { ok: true, how: 'an ordinary wallet signature' }; } catch { /* not this kind */ }
  }
  const r = await read('base', [
    { method: 'eth_getCode', params: [plan.wallet, 'latest'] },
    ...(sig.length <= 4000 ? [{ method: 'eth_call', params: [{ to: plan.wallet, data: enc('isValidSignature', [hashMessage(message), sig]) }, 'latest'] }] : []),
  ]);
  const isContract = typeof r[0]?.result === 'string' && r[0].result !== '0x';
  if (isContract && typeof r[1]?.result === 'string' && r[1].result.slice(0, 10).toLowerCase() === '0x1626ba7e') return { ok: true, how: 'a smart wallet signature (ERC-1271)' };
  return { ok: false, why: isContract ? "the plan's smart wallet does not accept this signature" : "the signature is not from the plan's wallet" };
}

/** Whether the plan's wallet may speak for the token: it deployed it, or a getter on the token names it. */
export function walletRole(plan: Plan, f: ChainFacts): string | undefined {
  const c = f.created && 'block' in f.created ? f.created : undefined;
  if (c?.deployer === plan.wallet) return 'deployed the token';
  const a = f.admins.find((x) => x.address === plan.wallet);
  return a ? `is named by the token's ${a.role}()` : undefined;
}

export type LineState = 'as planned' | 'changed' | 'unknown';
export interface Line { label: string; plan: string; chain: string; state: LineState; source: string }

const pctOf = (x: bigint, supply: bigint) => (supply > 0n ? Number((x * 1_000_000n) / supply) / 10_000 : NaN);
const fmtPct = (x: number) => `${x.toFixed(2).replace(/\.?0+$/, '')}%`;
const normUrl = (u: string) => u.trim().replace(/\/+$/, '').replace(/^https:\/\/([^/]+)/i, (_, h: string) => 'https://' + h.toLowerCase());
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** The plan against the chain now, one line per promise. */
export function compareLines(plan: Plan, f: ChainFacts, now = new Date()): Line[] {
  const at = `public Base node via r0's relay, block ${f.block}`;
  const src = (what: string) => `${what} on the token, ${at}`;
  const out: Line[] = [];
  const same = (label: string, p: string, c: string | undefined, what: string) => out.push(c === undefined
    ? { label, plan: p, chain: 'not readable', state: 'unknown', source: `the token has no readable ${what}` }
    : { label, plan: p, chain: c, state: c === p ? 'as planned' : 'changed', source: src(what) });
  same('Name', plan.name.chosen.name, f.name, 'name()');
  same('Ticker', plan.name.chosen.ticker, f.symbol, 'symbol()');
  if (plan.image) out.push(f.image === undefined
    ? { label: 'Picture', plan: plan.image, chain: 'not on the chain', state: 'unknown', source: 'the token publishes no picture address that this card can read; the picture itself is never loaded' }
    : { label: 'Picture', plan: plan.image, chain: f.image, state: normUrl(f.image) === normUrl(plan.image) ? 'as planned' : 'changed', source: `${src(f.imageFrom!)}; the address is compared, the picture is never loaded` });
  if (plan.links.length || f.links?.length) {
    if (f.links === undefined) out.push({ label: 'Links', plan: plan.links.join(' ') || 'none', chain: 'not on the chain', state: 'unknown', source: 'the token keeps no links that this card can read' });
    else {
      const have = new Set(f.links.map(normUrl)), want = new Set(plan.links.map(normUrl));
      const missing = plan.links.filter((l) => !have.has(normUrl(l))), extra = f.links.filter((l) => !want.has(normUrl(l)));
      out.push({ label: 'Links', plan: plan.links.join(' ') || 'none', chain: f.links.join(' ') || 'none', state: missing.length || extra.length ? 'changed' : 'as planned', source: src(f.linksFrom!) });
    }
  }
  const share = plan.share.chosen, holders = holdersOf(plan), where = plan.shareAt.length ? holders.map(short).join(', ') : `the launch wallet${plan.lockAt ? ` and ${short(plan.lockAt)}` : ''}`;
  if (f.supply === undefined || holders.some((a) => f.balances[a] === undefined)) out.push({ label: 'Creator share', plan: fmtPct(share), chain: 'not readable', state: 'unknown', source: 'balanceOf() or totalSupply() did not answer' });
  else {
    const x = pctOf(holders.reduce((s, a) => s + f.balances[a], 0n), f.supply);
    out.push({ label: 'Creator share', plan: `${fmtPct(share)} at ${where}`, chain: `${fmtPct(x)} there now`, state: Math.abs(x - share) < 0.01 ? 'as planned' : 'changed',
      source: `${src("balanceOf() of the plan's addresses and totalSupply()")}${plan.shareAt.length ? '' : '; the plan names no other address, so tokens moved to another wallet of the creator count as changed'}` });
  }
  const l = plan.lock.chosen;
  if (l.percent > 0) {
    const p = `${fmtPct(l.percent)} for ${l.months} month${l.months === 1 ? '' : 's'}${plan.lockAt ? ` at ${short(plan.lockAt)}` : ''}`;
    const c = f.created && 'block' in f.created ? f.created : undefined;
    const end = c ? addMonths(c.time * 1000, l.months) : undefined;
    const b = plan.lockAt ? f.balances[plan.lockAt] : undefined;
    if (!plan.lockAt) out.push({ label: 'Lock', plan: p, chain: 'no lock address in the plan', state: 'unknown', source: 'the plan names no address where the lock sits' });
    else if (b === undefined || f.supply === undefined) out.push({ label: 'Lock', plan: p, chain: 'not readable', state: 'unknown', source: 'balanceOf() of the lock address did not answer' });
    else if (end === undefined) out.push({ label: 'Lock', plan: p, chain: `${fmtPct(pctOf(b, f.supply))} at the lock address now`, state: 'unknown', source: `${src('balanceOf() of the lock address')}; the token's creation time is not known, so the end of the lock is not known` });
    else if (now.getTime() >= end) out.push({ label: 'Lock', plan: p, chain: `the planned lock time ended ${new Date(end).toISOString().slice(0, 10)}; ${fmtPct(pctOf(b, f.supply))} at the lock address now`, state: 'unknown', source: `${src('balanceOf() of the lock address')}; whether it held until the end is not read` });
    else {
      const x = pctOf(b, f.supply);
      out.push({ label: 'Lock', plan: p, chain: `${fmtPct(x)} at the lock address now, planned until ${new Date(end).toISOString().slice(0, 10)}`, state: x + 0.01 > l.percent ? 'as planned' : 'changed', source: `${src('balanceOf() of the lock address')}; the lock contract's own rules are not read` });
    }
  }
  out.push({ label: 'Fee split', plan: plan.fees.chosen, chain: 'not read', state: 'unknown', source: 'where fees go depends on the launch contract, which this card does not interpret' });
  if (plan.promises !== NOTHING_PROMISED) out.push({ label: 'What buyers were told', plan: plan.promises, chain: 'not on the chain', state: 'unknown', source: 'words to buyers are not something the chain shows' });
  return out;
}

/** The same day of the month, `months` later (the last day if that month is shorter), in UTC. */
export function addMonths(ms: number, months: number): number {
  const d = new Date(ms), y = d.getUTCFullYear(), m = d.getUTCMonth() + months;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return Date.UTC(y, m, Math.min(d.getUTCDate(), last), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());
}

/** The plan must be older than the token: r0's signed time of the read-back against the creation block's time. */
export function timeLine(lockedAt: string, f: ChainFacts): { status: 'pass' | 'fail' | 'warn'; detail: string } {
  const at = Date.parse(lockedAt) / 1000;
  const day = (s: number) => new Date(s * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  if (!f.code) return { status: 'fail', detail: 'there is no contract at this address on Base' };
  if (!f.created) return { status: 'warn', detail: `the token's creation could not be found (${f.createdWhy ?? 'no answer'}), so the order is not known` };
  if ('before' in f.created) return { status: 'fail', detail: `made after launch: the token already existed on ${day(f.created.before)}, and the plan is from ${day(at)}` };
  if (at < f.created.time) return { status: 'pass', detail: `the plan was locked ${day(at)}, the token was created ${day(f.created.time)} (block ${f.created.block})` };
  return { status: 'fail', detail: `made after launch: the token was created ${day(f.created.time)} (block ${f.created.block}), the plan was locked later, ${day(at)}` };
}
