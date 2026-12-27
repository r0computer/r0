// Prepares (never sends) a submit for an Azzle Nano bounty on Base: reads the task and its public scope, optionally
// does the work with worker.ts, and prints the unsigned transactions with the exact USDC and an ETH estimate the worker
// wallet needs. Read-only RPC calls; no key is loaded, nothing is signed or broadcast.
// Contract addresses come from Azzle's deployment manifest, loaded at run time (contracts/deployments/base-8453-nano.json).
import { createPublicClient, http, parseAbi, encodeFunctionData, getAddress, formatUnits, formatEther, type Address, type Hex } from 'viem';
import { base } from 'viem/chains';
import { CouldNotCheck, NotOnBase, isNotOnBase } from './errors.ts';

export const MANIFEST_URL = 'https://raw.githubusercontent.com/azzle-lab/azzle/main/contracts/deployments/base-8453-nano.json';
const MODE_STATE = 8; // TaskRegistryV2 state MODE: the task runs in a mode contract
const registryAbi = parseAbi([
  'function taskCount() view returns (uint256)',
  'function taskMode(uint256) view returns (address)',
  'function tasks(uint256) view returns (address poster, address worker, uint256 totalAmount, uint256 funded, uint256 released, uint64 deadline, uint64 fundingDeadline, uint64 deliveredAt, uint8 state, uint32 quoteId)',
]);
const scopeAbi = parseAbi(['function scopeOf(uint256 taskId) view returns (string)']);
const bountyAbi = parseAbi([
  'function bounties(uint256) view returns (address poster, uint64 submitDeadline, uint64 pickDeadline, uint64 rejectedAt, uint8 status, uint128 amount, uint64 bond)',
  'function submissionCount(uint256 taskId) view returns (uint256)',
  'function submission(uint256 taskId, uint256 i) view returns ((address worker, bool viaVault, bytes32 workHash))',
  'function submit(uint256 taskId, bytes32 workHash) returns (uint256)',
]);
const erc20Abi = parseAbi(['function allowance(address owner, address spender) view returns (uint256)', 'function balanceOf(address account) view returns (uint256)', 'function approve(address spender, uint256 amount) returns (bool)']);

export interface NanoTask { id: string; localId: bigint; poster: Address; amount: bigint; bond: bigint; submitDeadline: number; status: number; submissions: number; alreadySubmitted: boolean; scope: string; bountyMode: Address; usdc: Address }
export interface UnsignedTx { step: string; to: Address; data: Hex; value: '0x0'; gas: string; simulated: string }

export function parseTaskId(id: string): bigint {
  const m = /^v2:nano:([1-9]\d*)$/.exec(id);
  if (!m) throw new NotOnBase('task id must be v2:nano:N');
  return BigInt(m[1]);
}

export async function loadManifest(fetchImpl: typeof fetch = fetch, url = MANIFEST_URL): Promise<any> {
  const r = await fetchImpl(url, { redirect: 'error' });
  if (!r.ok) throw new Error(`manifest: ${r.status}`);
  const m: any = await r.json();
  if (String(m.chainId) !== '8453' || !m.modes?.bounty || !m.taskRegistry || !m.taskScopeRegistry || !m.external?.usdc) throw new Error('not the Azzle Nano manifest for Base (8453)');
  return m;
}

export function client(rpc = process.env.BASE_RPC_URL ?? 'https://mainnet.base.org') { return createPublicClient({ chain: base, transport: http(rpc, { timeout: 15_000, retryCount: 1 }) }); }

/** AZZLE-err: the public Base RPCs tried in order after the one given (--rpc or BASE_RPC_URL), when one fails. */
export const PUBLIC_RPCS = ['https://mainnet.base.org', 'https://base-rpc.publicnode.com'];
export function rpcList(given?: string): string[] { return [...new Set([given ?? process.env.BASE_RPC_URL, ...PUBLIC_RPCS].filter((x): x is string => !!x))]; }

/** The manifest, tried twice; when it cannot be had, CouldNotCheck (not a verdict on any delivery). */
export async function loadManifestOrCouldNot(fetchImpl: typeof fetch = fetch): Promise<any> {
  let last: any;
  for (let i = 0; i < 2; i++) { try { return await loadManifest(fetchImpl); } catch (e) { last = e; } }
  throw new CouldNotCheck(`Azzle's contract manifest could not be loaded from GitHub (${last?.message ?? last})`);
}

/** readSubmissions on each RPC in turn. An answer that fails the check (NotOnBase) ends it at once; when every RPC
 *  fails, CouldNotCheck names each one and why. */
export async function readSubmissionsAny(rpcs: string[], m: any, id: string, mk: (rpc: string) => ReturnType<typeof client> = client, say: (line: string) => void = () => {}) {
  const why: string[] = [];
  for (const [i, rpc] of rpcs.entries()) {
    try { return await readSubmissions(mk(rpc), m, id); } catch (e: any) {
      if (isNotOnBase(e)) throw e;
      const reason = String(e?.shortMessage ?? e?.message ?? e).split('\n')[0].slice(0, 160);
      why.push(`${new URL(rpc).host}: ${reason}`);
      // NIGHT-4aa: say so before another RPC is asked (someone who gave --rpc may not want a public one to see the lookup)
      if (i + 1 < rpcs.length) say(`${new URL(rpc).host} could not be read (${reason}); asking ${new URL(rpcs[i + 1]).host} instead`);
    }
  }
  throw new CouldNotCheck(`Base could not be read (${why.join('; ')})`);
}

export async function readTask(pc: ReturnType<typeof client>, m: any, id: string, worker: Address): Promise<NanoTask> {
  if ((await pc.getChainId()) !== 8453) throw new Error('the RPC is not Base mainnet');
  const localId = parseTaskId(id);
  const reg = getAddress(m.taskRegistry), bountyMode = getAddress(m.modes.bounty);
  const count = await pc.readContract({ address: reg, abi: registryAbi, functionName: 'taskCount' });
  if (localId > count) throw new NotOnBase(`${id} does not exist on Base (${count} tasks)`);
  const t = await pc.readContract({ address: reg, abi: registryAbi, functionName: 'tasks', args: [localId] });
  if (t[8] !== MODE_STATE) throw new Error(`${id} is not a mode task (state ${t[8]})`);
  const mode = getAddress(await pc.readContract({ address: reg, abi: registryAbi, functionName: 'taskMode', args: [localId] }));
  if (mode !== bountyMode) throw new NotOnBase(`${id} is not a Bounty task on Base (mode contract ${mode})`);
  const b = await pc.readContract({ address: bountyMode, abi: bountyAbi, functionName: 'bounties', args: [localId] });
  const n = Number(await pc.readContract({ address: bountyMode, abi: bountyAbi, functionName: 'submissionCount', args: [localId] }));
  let already = false;
  for (let i = 0; i < Math.min(n, 64) && !already; i++) {
    const s = await pc.readContract({ address: bountyMode, abi: bountyAbi, functionName: 'submission', args: [localId, BigInt(i)] });
    already = s.worker.toLowerCase() === worker.toLowerCase();
  }
  const scope = await pc.readContract({ address: getAddress(m.taskScopeRegistry), abi: scopeAbi, functionName: 'scopeOf', args: [localId] });
  return { id, localId, poster: b[0], submitDeadline: Number(b[1]), status: b[4], amount: b[5], bond: BigInt(b[6]), submissions: n, alreadySubmitted: already, scope, bountyMode, usdc: getAddress(m.external.usdc) };
}

/** The unsigned transactions for one submit, with what the wallet needs. The approval is for the exact bond, not an
 *  unlimited amount. ETH is an estimate: gas × the current max fee, plus 50% for Base's L1 data fee and fee changes. */
export async function prepareSubmit(pc: ReturnType<typeof client>, t: NanoTask, worker: Address, workHash: Hex) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(workHash)) throw new Error('workHash must be 0x + 64 hex');
  const notes: string[] = [];
  const now = Math.floor(Date.now() / 1000);
  if (t.submitDeadline && t.submitDeadline <= now) notes.push(`the submit deadline passed (${new Date(t.submitDeadline * 1000).toISOString()})`);
  if (t.alreadySubmitted) notes.push('this worker already submitted to this bounty');
  const [allowance, usdcBal, ethBal, fees] = await Promise.all([
    pc.readContract({ address: t.usdc, abi: erc20Abi, functionName: 'allowance', args: [worker, t.bountyMode] }),
    pc.readContract({ address: t.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [worker] }),
    pc.getBalance({ address: worker }),
    pc.estimateFeesPerGas(),
  ]);
  const txs: UnsignedTx[] = [];
  const sim = async (to: Address, data: Hex, fallbackGas: bigint) => {
    try { await pc.call({ account: worker, to, data }); } catch (e: any) { return { gas: fallbackGas, simulated: `reverts now: ${(e?.shortMessage ?? e?.message ?? String(e)).slice(0, 160)}` }; }
    try { return { gas: await pc.estimateGas({ account: worker, to, data }), simulated: 'ok' }; } catch { return { gas: fallbackGas, simulated: 'ok (gas not estimable, upper bound used)' }; }
  };
  if (t.bond > 0n && allowance < t.bond) {
    const data = encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [t.bountyMode, t.bond] });
    const s = await sim(t.usdc, data, 60_000n);
    txs.push({ step: 'approve-usdc-bond', to: t.usdc, data, value: '0x0', gas: s.gas.toString(), simulated: s.simulated });
  }
  const data = encodeFunctionData({ abi: bountyAbi, functionName: 'submit', args: [t.localId, workHash] });
  const s = txs.length ? { gas: 250_000n, simulated: 'not simulated: needs the approval above first (gas upper bound)' } : await sim(t.bountyMode, data, 250_000n);
  txs.push({ step: 'submit', to: t.bountyMode, data, value: '0x0', gas: s.gas.toString(), simulated: s.simulated });
  const gas = txs.reduce((a, x) => a + BigInt(x.gas), 0n);
  const eth = (gas * fees.maxFeePerGas * 3n) / 2n;
  return {
    chainId: 8453, from: worker, task: t.id, workHash, transactions: txs, notes,
    needs: {
      usdc: { raw: t.bond.toString(), display: `${formatUnits(t.bond, 6)} USDC (the submit bond, taken by the Bounty contract)`, have: formatUnits(usdcBal, 6), short: usdcBal >= t.bond ? '0' : formatUnits(t.bond - usdcBal, 6) },
      eth: { raw: eth.toString(), display: `${formatEther(eth)} ETH (estimate: ${gas} gas at ${formatUnits(fees.maxFeePerGas, 9)} gwei max fee, +50%)`, have: formatEther(ethBal), short: ethBal >= eth ? '0' : formatEther(eth - ethBal) },
    },
    bounty: { amount: `${formatUnits(t.amount, 6)} USDC`, submitDeadline: t.submitDeadline ? new Date(t.submitDeadline * 1000).toISOString() : 'none', status: t.status, submissions: t.submissions },
    signed: false,
  };
}

/** The newest Bounty tasks that still take submissions (read-only). */
export async function openBounties(pc: ReturnType<typeof client>, m: any, max = 10, scan = 200) {
  const reg = getAddress(m.taskRegistry), bountyMode = getAddress(m.modes.bounty), now = Math.floor(Date.now() / 1000);
  const count = Number(await pc.readContract({ address: reg, abi: registryAbi, functionName: 'taskCount' }));
  const out: { id: string; amount: string; bond: string; submitDeadline: string; submissions: number; scope: string }[] = [];
  for (let i = count; i >= Math.max(1, count - scan) && out.length < max; i--) {
    const id = BigInt(i);
    const t = await pc.readContract({ address: reg, abi: registryAbi, functionName: 'tasks', args: [id] });
    if (t[8] !== MODE_STATE) continue;
    if (getAddress(await pc.readContract({ address: reg, abi: registryAbi, functionName: 'taskMode', args: [id] })) !== bountyMode) continue;
    const b = await pc.readContract({ address: bountyMode, abi: bountyAbi, functionName: 'bounties', args: [id] });
    if (Number(b[1]) && Number(b[1]) <= now) continue;
    const scope = await pc.readContract({ address: getAddress(m.taskScopeRegistry), abi: scopeAbi, functionName: 'scopeOf', args: [id] });
    const n = Number(await pc.readContract({ address: bountyMode, abi: bountyAbi, functionName: 'submissionCount', args: [id] }));
    out.push({ id: `v2:nano:${i}`, amount: formatUnits(b[5], 6), bond: formatUnits(BigInt(b[6]), 6), submitDeadline: Number(b[1]) ? new Date(Number(b[1]) * 1000).toISOString() : 'none', submissions: n, scope: scope.slice(0, 160) });
  }
  return { count, open: out };
}

/** AZZLE-verify: what Base says about one Bounty task, for the verifier: the posted task text (null when none is
 *  onchain) and every submission's worker and workHash. Read-only. */
export async function readSubmissions(pc: ReturnType<typeof client>, m: any, id: string, max = 500): Promise<{ taskId: string; scope: string | null; submissions: { index: number; worker: string; workHash: string }[]; contract: string }> {
  if ((await pc.getChainId()) !== 8453) throw new Error('the RPC is not Base mainnet');
  const localId = parseTaskId(id);
  const reg = getAddress(m.taskRegistry), bountyMode = getAddress(m.modes.bounty);
  const count = await pc.readContract({ address: reg, abi: registryAbi, functionName: 'taskCount' });
  if (localId > count) throw new NotOnBase(`${id} does not exist on Base (${count} tasks)`);
  const mode = getAddress(await pc.readContract({ address: reg, abi: registryAbi, functionName: 'taskMode', args: [localId] }));
  if (mode !== bountyMode) throw new NotOnBase(`${id} is not a Bounty task on Base (mode contract ${mode})`);
  const n = Number(await pc.readContract({ address: bountyMode, abi: bountyAbi, functionName: 'submissionCount', args: [localId] }));
  const submissions = [];
  for (let i = 0; i < Math.min(n, max); i++) {
    const s = await pc.readContract({ address: bountyMode, abi: bountyAbi, functionName: 'submission', args: [localId, BigInt(i)] });
    submissions.push({ index: i, worker: getAddress(s.worker), workHash: s.workHash });
  }
  const scope = await pc.readContract({ address: getAddress(m.taskScopeRegistry), abi: scopeAbi, functionName: 'scopeOf', args: [localId] });
  return { taskId: id, scope: scope ? scope : null, submissions, contract: bountyMode };
}
