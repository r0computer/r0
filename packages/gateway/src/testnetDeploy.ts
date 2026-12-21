// Deploys r0's two contracts on Base Sepolia by itself once the testnet key is funded, then the gateway's chain
// detection switches from "not anchored" to the public chain and anchors every queued receipt batch.
// Safe to run often (each gateway hour, each deploy): it only reads until the balance covers the deployment with
// margin, refuses any chain but 84532, resumes a half-finished deployment instead of paying twice, and holds a lock.
import fs from 'node:fs';
import path from 'node:path';
import { createPublicClient, createWalletClient, http, encodeDeployData, parseAbi, type Hex, type Address, defineChain } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';
import { R0AttestationRegistry_BYTECODE, R0AttestationRegistry_RUNTIME, R0ReceiptAnchor_BYTECODE, R0ReceiptAnchor_RUNTIME } from './contractCode.ts';
import type { Deployment } from './chain.ts';
import { log } from './log.ts';

export const BASE_SEPOLIA_CHAIN_ID = 84532;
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
}

export type AutoDeployResult =
  | { state: 'no-key' }
  | { state: 'deployed' | 'already'; address: Address; deployment: Deployment }
  | { state: 'waiting'; address: Address; balanceWei: string; needWei: string }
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
  const rpc = opts.rpc ?? 'https://sepolia.base.org';
  const chain = defineChain({ ...baseSepolia, rpcUrls: { default: { http: [rpc] } } });
  const pub = createPublicClient({ chain, transport: http(rpc, { timeout: 30_000 }) });
  const wallet = createWalletClient({ chain, transport: http(rpc, { timeout: 30_000 }), account });
  const finalPath = path.join(opts.deploymentsDir, 'base-sepolia.json');
  const pendingPath = path.join(opts.deploymentsDir, 'base-sepolia.pending.json');
  const lockPath = path.join(opts.deploymentsDir, 'base-sepolia.lock');
  const timeout = opts.timeoutMs ?? 180_000;

  let chainId: number;
  try { chainId = await pub.getChainId(); } catch (e: any) { return { state: 'error', address, reason: `rpc: ${String(e?.shortMessage ?? e?.message ?? e).slice(0, 80)}` }; }
  if (chainId !== BASE_SEPOLIA_CHAIN_ID) return { state: 'refused', address, reason: `chain ${chainId} is not Base Sepolia (84532)` };

  const codeIs = async (a: Address | undefined, runtime: string) => !!a && ((await pub.getBytecode({ address: a })) ?? '0x').toLowerCase() === runtime.toLowerCase();
  const done = readJson<Deployment>(finalPath);
  if (done?.network === 'base-sepolia' && ADDR_RE.test(done.registry) && ADDR_RE.test(done.anchor)) {
    if (await codeIs(done.anchor, R0ReceiptAnchor_RUNTIME) && await codeIs(done.registry, R0AttestationRegistry_RUNTIME)) return { state: 'already', address, deployment: done };
    return { state: 'refused', address, reason: 'base-sepolia.json exists but its contracts are not on this chain; check by hand' };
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
    const registryData = encodeDeployData({ abi: parseAbi(['constructor(address dcapVerifier)']), bytecode: R0AttestationRegistry_BYTECODE, args: [opts.dcapVerifier ?? AUTOMATA_DCAP_BASE_SEPOLIA] });
    const anchorData = R0ReceiptAnchor_BYTECODE as Hex;
    let pending = readJson<Pending>(pendingPath);
    if (pending && pending.deployer.toLowerCase() !== address.toLowerCase()) return { state: 'refused', address, reason: 'a pending deployment belongs to another key; check by hand' };

    // Funding check: both deployments (or what is left of them) plus a reserve for anchoring, at today's fee, x2.
    const gasOf = async (data: Hex) => { try { return await pub.estimateGas({ account: address, data }); } catch { return FALLBACK_DEPLOY_GAS; } };
    const needRegistry = !(await codeIs(pending?.registry, R0AttestationRegistry_RUNTIME)) && !pending?.registryTx;
    const needAnchor = !(await codeIs(pending?.anchor, R0ReceiptAnchor_RUNTIME)) && !pending?.anchorTx;
    const gas = (needRegistry ? await gasOf(registryData) : 0n) + (needAnchor ? await gasOf(anchorData) : 0n) + RESERVE_GAS;
    const fees = await pub.estimateFeesPerGas();
    const need = gas * (fees.maxFeePerGas ?? fees.gasPrice ?? 1_000_000_000n) * 2n;
    const balance = await pub.getBalance({ address });
    if (balance < need) return { state: 'waiting', address, balanceWei: balance.toString(), needWei: need.toString() };

    pending ??= { deployer: address };
    const deployOne = async (label: 'registry' | 'anchor', data: Hex, runtime: string): Promise<{ address: Address; tx: Hex; block: bigint }> => {
      const txKey = `${label}Tx` as const;
      if (!pending![txKey]) {
        const tx = await wallet.sendTransaction({ account, chain, data, to: null } as any);
        pending![txKey] = tx; // written before waiting, so a crash here never pays twice
        writeAtomic(pendingPath, pending);
      }
      let rcpt;
      try { rcpt = await pub.waitForTransactionReceipt({ hash: pending![txKey]!, timeout }); } catch (e) {
        // Never mined and no longer known to the node: forget it so the next run sends it again.
        if (!(await pub.getTransaction({ hash: pending![txKey]! }).catch(() => null))) { delete pending![txKey]; writeAtomic(pendingPath, pending); }
        throw e;
      }
      if (rcpt.status !== 'success' || !rcpt.contractAddress) throw new Error(`${label} deployment reverted`);
      if (!(await codeIs(rcpt.contractAddress, runtime))) throw new Error(`${label} code differs from the compiled contract`);
      pending![label] = rcpt.contractAddress;
      writeAtomic(pendingPath, pending);
      log({ event: 'testnet_deploy', reason: label, tx: pending![txKey], chain: 'base-sepolia' });
      return { address: rcpt.contractAddress, tx: pending![txKey]!, block: rcpt.blockNumber };
    };
    const reg = await deployOne('registry', registryData, R0AttestationRegistry_RUNTIME);
    const anc = await deployOne('anchor', anchorData, R0ReceiptAnchor_RUNTIME);
    const deployment: Deployment = {
      network: 'base-sepolia', chainId: BASE_SEPOLIA_CHAIN_ID, registry: reg.address, anchor: anc.address, deployer: address,
      blockNumber: Number(anc.block > reg.block ? anc.block : reg.block), txs: { registry: reg.tx, anchor: anc.tx },
    };
    writeAtomic(finalPath, { ...deployment, deployedAt: new Date().toISOString(), note: 'Base Sepolia testnet (public); deployed automatically once the testnet key was funded' });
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
    case 'no-key': return 'no testnet key in ~/work/.secrets/testnet.env';
    case 'waiting': return `not funded: ${r.address} has ${eth(r.balanceWei)} ETH, needs ${eth(r.needWei)} ETH on Base Sepolia`;
    case 'deployed': return `deployed: registry ${r.deployment.registry}, anchor ${r.deployment.anchor}`;
    case 'already': return `already deployed: registry ${r.deployment.registry}, anchor ${r.deployment.anchor}`;
    default: return `${r.state}: ${r.reason}`;
  }
}
