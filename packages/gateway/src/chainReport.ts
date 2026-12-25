// X402-report: the facts of a report, read by r0's server from a public Base node. Every state read is pinned to one
// block (read once at the start), log searches end at it, so the buyer sees which block the facts are true at.
// The fact code is the app's own (token check A2, wallet summary A3/A4); only the reader differs. Names and text found
// onchain are quoted and marked unchecked: they are data for the model, never instructions.
import { keccak256, toBytes } from 'viem';
import { checkToken } from '../../app/src/lib/tokenCheck.ts';
import { gatherInsight, formatUnits, TOKENS, USUAL_SPENDERS } from '../../app/src/lib/walletInsight.ts';
import { quote } from '../../app/src/lib/txExplain.ts';
import { REPORT_CHAIN, type ReportFacts, type ReportFact, type ReportFlag } from '../../attest/src/chainReport.ts';

export type Read = (chain: string, calls: { method: string; params: unknown[] }[]) => Promise<{ result?: unknown; error?: string }[]>;
export type Source = (chain: string, addresses: string[]) => Promise<{ address: string; match: 'exact' | 'match' | 'none' | 'unknown' }[]>;

export class ReportNotRun extends Error { constructor(message: string, public status = 503) { super(message); } }

const hex = (n: bigint) => '0x' + n.toString(16);
const SERVER = 'public Base node, read by r0\'s server';
const DELEGATED = /^0xef0100([0-9a-fA-F]{40})$/;

/** A reader whose "latest" is one fixed block: eth_blockNumber answers it, and every "latest" tag becomes it. */
export function pinned(read: Read, block: bigint): Read {
  const tag = hex(block);
  return async (chain, calls) => {
    if (chain !== 'base') return read(chain, calls); // names on Ethereum (ENS) are read at its latest block
    const out: ({ result?: unknown; error?: string } | undefined)[] = calls.map((c) => (c.method === 'eth_blockNumber' ? { result: tag } : undefined));
    const rest = calls.map((c, i) => ({ c, i })).filter((x) => !out[x.i]);
    if (rest.length) {
      const got = await read(chain, rest.map(({ c }) => ({ method: c.method, params: c.params.map((p) => (p === 'latest' ? tag : p)) })));
      rest.forEach(({ i }, k) => { out[i] = got[k] ?? { error: 'no answer' }; });
    }
    return out as { result?: unknown; error?: string }[];
  };
}

const relabel = (s: string) => s.replace(/public node via r0's relay \(Base\)/, SERVER).replace(/ via r0$/, ', asked by r0\'s server');

export async function gatherReportFacts(address: string, readRaw: Read, source?: Source, now = () => new Date()): Promise<ReportFacts> {
  let head: bigint;
  try {
    const r = await readRaw('base', [{ method: 'eth_blockNumber', params: [] }]);
    head = BigInt(String(r[0]?.result));
    if (head <= 0n) throw new Error('no block');
  } catch { throw new ReportNotRun('the Base node did not answer, so no facts were read'); }
  const read = pinned(readRaw, head);
  const readAt = now().toISOString();
  const r1 = await read('base', [{ method: 'eth_getCode', params: [address, 'latest'] }, { method: 'eth_call', params: [{ to: address, data: '0x313ce567' }, 'latest'] }, { method: 'eth_call', params: [{ to: address, data: '0x18160ddd' }, 'latest'] }]).catch(() => []);
  const code = r1[0]?.result;
  if (typeof code !== 'string') throw new ReportNotRun('the Base node did not answer for this address, so no facts were read');
  const base = { address, chainId: REPORT_CHAIN.id, block: Number(head), readAt };
  const isToken = code.length > 2 && !DELEGATED.test(code) && typeof r1[1]?.result === 'string' && (r1[1].result as string).length >= 66 && typeof r1[2]?.result === 'string' && (r1[2].result as string).length >= 66;
  if (isToken) {
    const t = await checkToken('base', address, read as any, source as any);
    return { ...base, subject: 'token', facts: t.facts.map((f) => ({ ...f, source: relabel(f.source) })), flags: t.flags.map((f) => ({ level: f.level, text: f.text })) };
  }
  if (code.length > 2 && !DELEGATED.test(code)) return { ...base, subject: 'contract', ...await contractFacts(address, code, read, source, head) };
  return { ...base, subject: 'account', ...await accountFacts(address, read) };
}

const ZERO = '0x0000000000000000000000000000000000000000';
/** EIP-1967 slots: keccak256(label) - 1. */
const slot = (label: string) => '0x' + (BigInt(keccak256(toBytes(label))) - 1n).toString(16).padStart(64, '0');
const IMPL = slot('eip1967.proxy.implementation'), ADMIN = slot('eip1967.proxy.admin');
const addrIn = (w: unknown) => (typeof w === 'string' && /^0x[0-9a-f]{64}$/i.test(w) && BigInt(w) !== 0n ? '0x' + w.slice(26) : undefined);

async function contractFacts(address: string, code: string, read: Read, source: Source | undefined, head: bigint): Promise<{ facts: ReportFact[]; flags: ReportFlag[] }> {
  const facts: ReportFact[] = [], flags: ReportFlag[] = [];
  const fact = (label: string, value: string, src = SERVER) => facts.push({ label, value, source: src });
  fact('Code size', `${(code.length - 2) / 2} bytes`);
  const r = await read('base', [
    { method: 'eth_call', params: [{ to: address, data: '0x8da5cb5b' }, 'latest'] }, // owner()
    { method: 'eth_getStorageAt', params: [address, IMPL, 'latest'] }, { method: 'eth_getStorageAt', params: [address, ADMIN, 'latest'] },
    { method: 'eth_getBalance', params: [address, 'latest'] },
    { method: 'eth_call', params: [{ to: address, data: '0xa0e67e2b' }, 'latest'] }, // getOwners() (Safe)
    { method: 'eth_call', params: [{ to: address, data: '0xe75235b8' }, 'latest'] }, // getThreshold() (Safe)
  ]).catch(() => []);
  const owner = addrIn(r[0]?.result) ?? (typeof r[0]?.result === 'string' && /^0x0{64}$/.test(r[0].result as string) ? ZERO : undefined);
  if (owner === undefined) fact('Owner', 'no owner() answer (unknown whether someone controls it)');
  else if (owner === ZERO) fact('Owner', 'renounced (owner() is the zero address)');
  else { fact('Owner', owner); flags.push({ level: 'info', text: `The contract has an owner (${owner}). What the owner may do is only visible in its source code.` }); }
  const impl = addrIn(r[1]?.result), admin = addrIn(r[2]?.result);
  if (impl) { fact('Upgradeable', `yes: an EIP-1967 proxy; the code now runs from ${impl}${admin ? `, and ${admin} can replace it` : ''}`); flags.push({ level: 'warn', text: `The contract's code can be replaced (an upgradeable proxy${admin ? ` controlled by ${admin}` : ''}).` }); }
  else fact('Upgradeable', 'no EIP-1967 proxy found (other upgrade patterns are not checked)');
  if (typeof r[3]?.result === 'string') fact('ETH balance', `${formatUnits(BigInt(r[3].result as string), 18)} ETH`); else fact('ETH balance', 'could not be read');
  const th = typeof r[5]?.result === 'string' && (r[5].result as string).length === 66 ? BigInt(r[5].result as string) : undefined;
  const owners = typeof r[4]?.result === 'string' && (r[4].result as string).length > 130 ? Number(BigInt('0x' + (r[4].result as string).slice(66, 130))) : undefined;
  if (th !== undefined && owners !== undefined && owners > 0 && owners < 1000 && th > 0n && th <= BigInt(owners)) fact('Multisig (Safe-style)', `${th} of ${owners} signers must approve a transaction`);
  if (source) {
    const want = [address, ...(impl ? [impl] : [])];
    const got = await source('base', want).catch(() => want.map((a) => ({ address: a, match: 'unknown' as const })));
    for (const g of got) {
      const which = g.address.toLowerCase() === address.toLowerCase() ? 'Source code' : 'Source code of the code it runs';
      fact(which, g.match === 'exact' || g.match === 'match' ? 'published and matches the deployed code' : g.match === 'none' ? 'NOT published' : 'unknown', 'Sourcify, asked by r0\'s server');
      if (g.match === 'none') flags.push({ level: 'warn', text: `${which === 'Source code' ? 'The contract' : 'The code it runs'} has no published source code: no one can read what it does.` });
    }
  }
  const back = (d: number) => hex(head - BigInt(d * 43200)); // Base: one block every 2 s
  const ages = await read('base', [1, 7].map((d) => ({ method: 'eth_getCode', params: [address, back(d)] }))).catch(() => []);
  const has = (i: number) => (typeof ages[i]?.result === 'string' ? (ages[i].result as string).length > 2 : undefined);
  const day = has(0), week = has(1);
  fact('Age', day === false ? 'created less than a day before this block' : day && week === false ? 'between 1 and 7 days old' : day && week ? 'more than 7 days old' : 'unknown (the node did not answer)');
  if (day === false) flags.push({ level: 'warn', text: 'The contract is less than a day old.' });
  return { facts, flags };
}

async function accountFacts(address: string, read: Read): Promise<{ facts: ReportFact[]; flags: ReportFlag[] }> {
  const x = await gatherInsight(read as any, address, ['base']);
  const c = x.chains[0];
  if (!c?.ok) throw new ReportNotRun('the Base node did not answer for this address, so no facts were read');
  const facts: ReportFact[] = [], flags: ReportFlag[] = [];
  const fact = (label: string, value: string, src = SERVER) => facts.push({ label, value, source: src });
  const name = x.names?.[address.toLowerCase()];
  if (name) fact('Name (set by its owner, unchecked text; forward and reverse records agree)', `${quote(name.name, 60)} (${name.label})`, 'Basename / ENS records');
  fact('Account type', c.delegate ? `key account (EOA) with an EIP-7702 delegation to ${c.delegate}` : c.isContract === undefined ? 'could not be read' : 'key account (EOA), no contract code');
  if (c.delegate) flags.push({ level: 'warn', text: `This key account has delegated to the contract ${c.delegate} (EIP-7702), which can act for it, including moving its funds.` });
  fact('ETH balance', c.native !== undefined ? `${formatUnits(c.native, 18)} ETH` : 'could not be read');
  fact('Transactions sent (nonce)', c.nonce !== undefined ? String(c.nonce) : 'could not be read');
  const listed = TOKENS.base.map((t) => t.symbol).join(', ');
  fact('Token balances (only these were checked: ' + listed + ')', c.tokens.length ? c.tokens.map((t) => `${formatUnits(t.amount, t.decimals)} ${t.symbol}`).join(', ') : 'none of them');
  if (c.unread.length) { fact('Not read', c.unread.join(', ')); flags.push({ level: 'info', text: 'Some facts could not be read: ' + c.unread.join(', ') + '.' }); }
  if (c.activity) {
    const ins = c.activity.filter((t) => t.dir === 'in').length, outs = c.activity.length - ins;
    fact(`Transfers of the listed tokens in the last ${c.activityBlocks!.toLocaleString('en')} blocks`, `${c.activity.length + (c.activityCut ?? 0)} found (${ins} in and ${outs} out among the ${c.activity.length} newest)${c.activityPartial ? '; incomplete: some blocks could not be read' : ''}. ETH sent directly is not counted (it leaves no log).`);
  }
  const active = c.approvals.filter((a) => a.active), unknown = c.approvals.filter((a) => a.amount === undefined);
  fact(`Token approvals given (searched the newest blocks; older ones only to ${USUAL_SPENDERS.base.map((s) => s.name).join(', ')})`, `${active.length} still active${active.filter((a) => a.unlimited).length ? ` (${active.filter((a) => a.unlimited).length} unlimited)` : ''}, ${c.approvals.length - active.length - unknown.length} no longer active, ${unknown.length} could not be read${c.approvalsPartial ? '; the search was incomplete' : ''}${c.approvalsCut ? `; ${c.approvalsCut} more not listed` : ''}`);
  for (const a of active.slice(0, 8)) {
    fact(`Approval: ${a.tokenName}`, `spender ${a.spender}${a.spenderName ? ` (${a.spenderName})` : ''}, ${a.unlimited ? 'unlimited' : `${formatUnits(a.amount!, a.decimals)} ${a.tokenName}`}, spender is ${a.spenderKind === 'contract' ? 'a contract' : a.spenderKind === 'plain' ? 'a plain address' : a.spenderKind === 'delegated' ? 'a key account with delegated code' : 'unknown'}`);
    if (a.spenderKind === 'plain' || a.spenderKind === 'delegated') flags.push({ level: 'warn', text: `An active ${a.tokenName} approval goes to ${a.spender}, which is not an ordinary contract. Approvals to such addresses are a common sign of a phishing signature.` });
  }
  return { facts, flags };
}
