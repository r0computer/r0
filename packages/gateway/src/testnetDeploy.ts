// Deploys r0's two contracts. Base Sepolia: by itself once the testnet key is funded, then the gateway's chain
// detection switches from "not anchored" to the public chain and anchors every queued receipt batch.
// Base mainnet (MAIN1): only when asked by hand (r0-testnet-deploy --mainnet), with the owner's wallet set as owner in
// the constructor, the hot key as the only operator, no onchain quote verifier, and the daily spend limit checked.
// Safe to run often: it only reads until the balance covers the deployment with margin, refuses any other chain,
// resumes a half-finished deployment instead of paying twice, and holds a lock.
import fs from 'node:fs';
import path from 'node:path';
import { createPublicClient, createWalletClient, http, encodeDeployData, parseAbi, type Hex, type Address, defineChain } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base, baseSepolia } from 'viem/chains';
import { estimateL1Fee } from 'viem/op-stack';
import { R0AttestationRegistry_BYTECODE, R0AttestationRegistry_RUNTIME, R0ReceiptAnchor_BYTECODE, R0ReceiptAnchor_RUNTIME } from './contractCode.ts';
import { R0AttestationRegistry_V1_RUNTIME, R0ReceiptAnchor_V1_RUNTIME } from './contractCodeV1.ts';
import type { Deployment } from './chain.ts';
import { log } from './log.ts';
import { costOf, ethText, type SpendGuard } from './spendGuard.ts';

export const BASE_SEPOLIA_CHAIN_ID = 84532;
export const BASE_CHAIN_ID = 8453;
/** The owner's own wallet (owner decision i): owner of both mainnet contracts from the constructor on. */
export const MAINNET_OWNER: Address = '0x638F3ddC0D44Eb30CBc999de1700D96Fe40195B7';
/** The hot key allowed to sign on Base mainnet (only record and anchor). */
export const MAINNET_OPERATOR: Address = '0x2AEd70aA992a9652eE0A5B32F2073c32403e9555';
export type DeployNetwork = 'base-sepolia' | 'base';
const NET = {
  'base-sepolia': { id: BASE_SEPOLIA_CHAIN_ID, chain: baseSepolia, rpc: 'https://sepolia.base.org', name: 'Base Sepolia', note: 'Base Sepolia testnet (public); deployed automatically once the testnet key was funded' },
  base: { id: BASE_CHAIN_ID, chain: base, rpc: 'https://mainnet.base.org', name: 'Base mainnet', note: 'Base mainnet (public); MAIN1, owner set in the constructor, the hot key may only record and anchor' },
} as const;
/** Automata DCAP attestation verifier v1.1 on Base Sepolia (the registry's onchain quote check). */
export const AUTOMATA_DCAP_BASE_SEPOLIA: Address = '0xaDdeC7e85c2182202b66E331f2a4A0bBB2cEEa1F';
/** Gas kept back after deploying, for the first anchoring and registry transactions. */
const RESERVE_GAS = 1_500_000n;
const FALLBACK_DEPLOY_GAS = 4_000_000n;
const LOCK_STALE_MS = 15 * 60_000;

export interface AutoDeployOptions {
  privateKey?: Hex;
  deploymentsDir: string;
  rpc?: string;
  /** Override for tests (an anvil started with --chain-id 84532). */
  dcapVerifier?: Address;
  timeoutMs?: number;
  /** Default base-sepolia. 'base' needs mainnet: true, owner, operator and a spend guard. */
  network?: DeployNetwork;
  mainnet?: boolean;
  owner?: Address;
  operator?: Address;
  guard?: SpendGuard;
}

export type AutoDeployResult =
  | { state: 'no-key' }
  | { state: 'deployed' | 'already'; address: Address; deployment: Deployment }
  | { state: 'waiting'; address: Address; balanceWei: string; needWei: string; network?: DeployNetwork }
  | { state: 'busy' | 'refused' | 'error'; address?: Address; reason: string };

interface Pending { deployer: Address; registry?: Address; registryTx?: Hex; anchor?: Address; anchorTx?: Hex }

const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const readJson = <T>(p: string): T | undefined => { try { return JSON.parse(fs.readFileSync(p, 'utf8')) as T; } catch { return undefined; } };
function writeAtomic(p: string, value: unknown) {
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1) + '\n');
  fs.renameSync(tmp, p);
}

export async function autoDeploy(opts: AutoDeployOptions): Promise<AutoDeployResult> {
  if (!opts.privateKey || !/^0x[0-9a-fA-F]{64}$/.test(opts.privateKey)) return { state: 'no-key' };
  const account = privateKeyToAccount(opts.privateKey);
  const address = account.address;
  const network: DeployNetwork = opts.network ?? 'base-sepolia';
  const net = NET[network];
  const mainnet = network === 'base';
  if (mainnet) {
    if (!opts.mainnet) return { state: 'refused', address, reason: 'Base mainnet deploys only when asked by hand (--mainnet)' };
    if (!opts.owner || !ADDR_RE.test(opts.owner) || !opts.operator || !ADDR_RE.test(opts.operator)) return { state: 'refused', address, reason: 'mainnet needs owner and operator addresses' };
    if (opts.operator.toLowerCase() !== address.toLowerCase()) return { state: 'refused', address, reason: 'the operator must be the deploying key' };
    if (!opts.guard) return { state: 'refused', address, reason: 'mainnet needs the daily spend guard' };
  }
  const owner = opts.owner ?? address, operator = opts.operator ?? address;
  const rpc = opts.rpc ?? net.rpc;
  const chain = defineChain({ ...net.chain, rpcUrls: { default: { http: [rpc] } } });
  const pub = createPublicClient({ chain, transport: http(rpc, { timeout: 30_000 }) });
  const wallet = createWalletClient({ chain, transport: http(rpc, { timeout: 30_000 }), account });
  const finalPath = path.join(opts.deploymentsDir, `${network}.json`);
  const pendingPath = path.join(opts.deploymentsDir, `${network}.pending.json`);
  const lockPath = path.join(opts.deploymentsDir, `${network}.lock`);
  const timeout = opts.timeoutMs ?? 180_000;

  let chainId: number;
  try { chainId = await pub.getChainId(); } catch (e: any) { return { state: 'error', address, reason: `rpc: ${String(e?.shortMessage ?? e?.message ?? e).slice(0, 80)}` }; }
  if (chainId !== net.id) return { state: 'refused', address, reason: `chain ${chainId} is not ${net.name} (${net.id})` };

  const codeOf = async (a: Address | undefined) => (a ? ((await pub.getBytecode({ address: a })) ?? '0x') : '0x').toLowerCase();
  const codeIs = async (a: Address | undefined, runtime: string) => !!a && (await codeOf(a)) === runtime.toLowerCase();
  const done = readJson<Deployment>(finalPath);
  if (done?.network === network && ADDR_RE.test(done.registry) && ADDR_RE.test(done.anchor)) {
    // The Base Sepolia contracts of 2026-12-20 predate the MAIN1 roles: their code is recognised as well.
    const anc = await codeOf(done.anchor), reg = await codeOf(done.registry);
    const same = (anc === R0ReceiptAnchor_RUNTIME.toLowerCase() && reg === R0AttestationRegistry_RUNTIME.toLowerCase())
      || (!mainnet && anc === R0ReceiptAnchor_V1_RUNTIME.toLowerCase() && reg === R0AttestationRegistry_V1_RUNTIME.toLowerCase());
    if (same) return { state: 'already', address, deployment: done };
    return { state: 'refused', address, reason: `${network}.json exists but its contracts are not on this chain; check by hand` };
  }

  fs.mkdirSync(opts.deploymentsDir, { recursive: true });
  try {
    const st = fs.statSync(lockPath);
    if (Date.now() - st.mtimeMs < LOCK_STALE_MS) return { state: 'busy', address, reason: 'another deployment run holds the lock' };
    fs.rmSync(lockPath, { force: true });
  } catch { /* no lock */ }
  let fd: number;
  try { fd = fs.openSync(lockPath, 'wx'); } catch { return { state: 'busy', address, reason: 'another deployment run holds the lock' }; }

  try {
    // Mainnet: no onchain quote verifier (the hot key must never call another contract); the owner can set one.
    const dcapAddr = opts.dcapVerifier ?? (mainnet ? '0x0000000000000000000000000000000000000000' : AUTOMATA_DCAP_BASE_SEPOLIA);
    const registryData = encodeDeployData({ abi: parseAbi(['constructor(address owner_, address attester_, address dcapVerifier)']), bytecode: R0AttestationRegistry_BYTECODE, args: [owner, operator, dcapAddr] });
    const anchorData = encodeDeployData({ abi: parseAbi(['constructor(address owner_, address anchorer_)']), bytecode: R0ReceiptAnchor_BYTECODE, args: [owner, operator] });
    let pending = readJson<Pending>(pendingPath);
    if (pending && pending.deployer.toLowerCase() !== address.toLowerCase()) return { state: 'refused', address, reason: 'a pending deployment belongs to another key; check by hand' };

    // Funding check: both deployments (or what is left of them) plus a reserve for anchoring, at today's fee, x2.
    const gasOf = async (data: Hex) => { try { return await pub.estimateGas({ account: address, data }); } catch { return FALLBACK_DEPLOY_GAS; } };
    const needRegistry = !(await codeIs(pending?.registry, R0AttestationRegistry_RUNTIME)) && !pending?.registryTx;
    const needAnchor = !(await codeIs(pending?.anchor, R0ReceiptAnchor_RUNTIME)) && !pending?.anchorTx;
    const gas = (needRegistry ? await gasOf(registryData) : 0n) + (needAnchor ? await gasOf(anchorData) : 0n) + RESERVE_GAS;
    const fees = await pub.estimateFeesPerGas();
    const feePerGas = fees.maxFeePerGas ?? fees.gasPrice ?? 1_000_000_000n;
    const need = gas * feePerGas * 2n;
    const balance = await pub.getBalance({ address });
    if (balance < need) return { state: 'waiting', address, balanceWei: balance.toString(), needWei: need.toString(), network };

    // Mainnet: the cost of each deployment (execution at the current max fee + the L1 data fee) must fit today's limit.
    const costEstimate = async (data: Hex) => (await gasOf(data)) * feePerGas
      + (mainnet ? await estimateL1Fee(pub as any, { account, chain, data, to: undefined } as any).catch(() => 50_000_000_000_000n) : 0n);
    if (mainnet) {
      const est = (needRegistry ? await costEstimate(registryData) : 0n) + (needAnchor ? await costEstimate(anchorData) : 0n);
      if (!opts.guard!.allows(est)) return { state: 'refused', address, reason: `the deployment (about ${ethText(est)} ETH) would go over today's limit of ${ethText(opts.guard!.limitWei)} ETH` };
    }

    pending ??= { deployer: address };
    const deployOne = async (label: 'registry' | 'anchor', data: Hex, runtime: string): Promise<{ address: Address; tx: Hex; block: bigint }> => {
      const txKey = `${label}Tx` as const;
      if (!pending![txKey]) {
        const est = mainnet ? await costEstimate(data) : 0n;
        if (mainnet && !opts.guard!.allows(est)) throw new Error(`the ${label} deployment would go over today's spend limit`);
        const tx = await wallet.sendTransaction({ account, chain, data, to: null } as any);
        pending![txKey] = tx; // written before waiting, so a crash here never pays twice
        writeAtomic(pendingPath, pending);
        if (mainnet) opts.guard!.reserve(tx, est);
      }
      let rcpt;
      try { rcpt = await pub.waitForTransactionReceipt({ hash: pending![txKey]!, timeout }); } catch (e) {
        // Never mined and no longer known to the node: forget it so the next run sends it again.
        if (!(await pub.getTransaction({ hash: pending![txKey]! }).catch(() => null))) { if (mainnet) opts.guard!.release(pending![txKey]!); delete pending![txKey]; writeAtomic(pendingPath, pending); }
        throw e;
      }
      if (mainnet) opts.guard!.record(pending![txKey]!, costOf(rcpt as any), `deploy ${label}`);
      if (rcpt.status !== 'success' || !rcpt.contractAddress) throw new Error(`${label} deployment reverted`);
      if (!(await codeIs(rcpt.contractAddress, runtime))) throw new Error(`${label} code differs from the compiled contract`);
      pending![label] = rcpt.contractAddress;
      writeAtomic(pendingPath, pending);
      log({ event: 'testnet_deploy', reason: label, tx: pending![txKey], chain: network });
      return { address: rcpt.contractAddress, tx: pending![txKey]!, block: rcpt.blockNumber };
    };
    const reg = await deployOne('registry', registryData, R0AttestationRegistry_RUNTIME);
    const anc = await deployOne('anchor', anchorData, R0ReceiptAnchor_RUNTIME);
    // Roles as the contracts hold them (read back, not assumed).
    if (mainnet) {
      const roleAbi = parseAbi(['function owner() view returns (address)', 'function anchorers(address) view returns (bool)', 'function attesters(address) view returns (bool)']);
      const rd = (address: Address, functionName: any, args: any[] = []) => pub.readContract({ address, abi: roleAbi, functionName, args } as any) as Promise<any>;
      const ok = String(await rd(anc.address, 'owner')).toLowerCase() === owner.toLowerCase() && String(await rd(reg.address, 'owner')).toLowerCase() === owner.toLowerCase()
        && await rd(anc.address, 'anchorers', [operator]) === true && await rd(reg.address, 'attesters', [operator]) === true;
      if (!ok) throw new Error('the deployed contracts do not hold the expected roles; check by hand');
    }
    const deployment: Deployment = {
      network, chainId: net.id, registry: reg.address, anchor: anc.address, deployer: address,
      blockNumber: Number(anc.block > reg.block ? anc.block : reg.block), txs: { registry: reg.tx, anchor: anc.tx },
      ...(mainnet ? { owner, operator, registryBlock: Number(reg.block), anchorBlock: Number(anc.block) } : {}),
    } as Deployment;
    writeAtomic(finalPath, { ...deployment, deployedAt: new Date().toISOString(), note: net.note });
    fs.rmSync(pendingPath, { force: true });
    return { state: 'deployed', address, deployment };
  } catch (e: any) {
    return { state: 'error', address, reason: String(e?.shortMessage ?? e?.message ?? e).slice(0, 160) };
  } finally {
    fs.closeSync(fd);
    fs.rmSync(lockPath, { force: true });
  }
}

/** One line for logs and the status file; never includes the key. */
export function describeDeploy(r: AutoDeployResult): string {
  const eth = (w: string) => (Number(BigInt(w) / 10n ** 12n) / 1e6).toFixed(6);
  switch (r.state) {
    case 'no-key': return 'no key';
    case 'waiting': return `not funded: ${r.address} has ${eth(r.balanceWei)} ETH, needs ${eth(r.needWei)} ETH on ${NET[r.network ?? 'base-sepolia'].name}`;
    case 'deployed': return `deployed: registry ${r.deployment.registry}, anchor ${r.deployment.anchor}`;
    case 'already': return `already deployed: registry ${r.deployment.registry}, anchor ${r.deployment.anchor}`;
    default: return `${r.state}: ${r.reason}`;
  }
}
