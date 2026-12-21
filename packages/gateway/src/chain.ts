// Onchain side: attestation registry records + receipt Merkle anchoring. Base Sepolia (84532) only.
// Until the testnet key is funded, the gateway uses a local anvil fork if one is reachable, else queues batches.
import { createPublicClient, createWalletClient, http, type Hex, type Address, parseAbi, defineChain } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';
import fs from 'node:fs';
import { log } from './log.ts';
import { inTurn } from './sendQueue.ts';

export const REGISTRY_ABI = parseAbi([
  'function recordOffchain(bytes32 measurement, bytes32 quoteHash, bytes32 composeHash, bytes mrtd, string provider, string model, uint64 verifiedAt) returns (uint256)',
  'function latest(bytes32 measurement) view returns ((bytes32 measurement, bytes32 quoteHash, bytes32 composeHash, bytes mrtd, string provider, string model, uint64 verifiedAt, uint8 method, address submitter) r, uint256 id, bool found)',
  'function count() view returns (uint256)',
  'event AttestationRecorded(uint256 indexed id, bytes32 indexed measurement, bytes32 quoteHash, string provider, string model, uint8 method)',
]);
export const ANCHOR_ABI = parseAbi([
  'function anchor(bytes32 root, uint32 leaves) returns (uint256)',
  'function anchoredAt(bytes32 root) view returns (uint64)',
  'function isIncluded(bytes32 receiptHash, bytes32[] proof, bytes32 root) view returns (bool)',
]);

export interface ChainInfo {
  network: 'base-sepolia' | 'anvil-fork' | 'none';
  chainId: number;
  rpc?: string;
  explorer?: string;
  registry?: Address;
  anchor?: Address;
  note: string;
}

export interface Deployment { chainId: number; registry: Address; anchor: Address; deployer: Address; network: string; blockNumber?: number; txs?: Record<string, string> }

function gweiToWei(v: string | undefined, dflt: bigint): bigint {
  if (v === undefined || !/^\d{1,6}(\.\d{1,9})?$/.test(v)) return dflt;
  const [i, f = ''] = v.split('.');
  return BigInt(i) * 1_000_000_000n + BigInt((f + '000000000').slice(0, 9));
}

export class Chain {
  info: ChainInfo;
  private wallet?: any;
  pub?: any;
  constructor(info: ChainInfo, privateKey?: Hex) {
    this.info = info;
    if (info.network === 'none' || !info.rpc) return;
    const chain = info.network === 'base-sepolia' ? baseSepolia : defineChain({ ...baseSepolia, id: 84532, name: 'anvil fork of Base Sepolia', rpcUrls: { default: { http: [info.rpc] } } });
    this.pub = createPublicClient({ chain, transport: http(info.rpc) });
    if (privateKey) this.wallet = createWalletClient({ chain, transport: http(info.rpc), account: privateKeyToAccount(privateKey) });
  }
  get writable() { return !!this.wallet && !!this.info.anchor; }
  /** C1: anchoring waits for a later round while the latest block's base fee is above this (default 0.5 gwei; Base
   *  Sepolia normally sits near 0.001 gwei). R0_ANCHOR_MAX_GWEI overrides it. */
  maxGasWei: bigint = gweiToWei(process.env.R0_ANCHOR_MAX_GWEI, 500_000_000n);

  /** The sent transaction if the root is onchain already (then nothing has to be sent again). */
  async anchoredTx(root: Hex, sent: Hex): Promise<Hex | undefined> {
    if (!this.pub || !this.info.anchor) return undefined;
    const at = await this.pub.readContract({ address: this.info.anchor, abi: ANCHOR_ABI, functionName: 'anchoredAt', args: [root] }) as bigint;
    return at > 0n ? sent : undefined;
  }

  /** Block and batch number of an anchoring transaction, from its own event. */
  async anchoredWhere(tx: Hex, root: Hex): Promise<{ block: number; batch: number } | undefined> {
    if (!this.pub?.getTransactionReceipt || !this.info.anchor) return undefined;
    const rc = await this.pub.getTransactionReceipt({ hash: tx });
    const l = rc.logs.find((x: any) => x.address.toLowerCase() === this.info.anchor!.toLowerCase() && String(x.topics[2]).toLowerCase() === root.toLowerCase());
    return l ? { block: Number(rc.blockNumber), batch: Number(BigInt(l.topics[1])) } : undefined;
  }

  anchorRoot(root: Hex, leaves: number, onSent?: (tx: Hex) => void): Promise<Hex> { return inTurn(() => this.sendAnchor(root, leaves, onSent)); }
  private async sendAnchor(root: Hex, leaves: number, onSent?: (tx: Hex) => void): Promise<Hex> {
    if (!this.wallet || !this.info.anchor) throw new Error('chain not writable');
    const gas: bigint = (await this.pub!.getBlock({ blockTag: 'latest' })).baseFeePerGas ?? 0n;
    if (gas > this.maxGasWei) { log({ event: 'anchor_wait', reason: 'gas price above cap', chain: this.info.network }); throw new Error('gas price above cap; retry next round'); }
    const hash = await this.wallet.writeContract({ address: this.info.anchor, abi: ANCHOR_ABI, functionName: 'anchor', args: [root, leaves], chain: undefined, account: this.wallet.account! });
    onSent?.(hash);
    const rc = await this.pub!.waitForTransactionReceipt({ hash, timeout: 120_000 });
    if (rc?.status === 'reverted') throw new Error('the anchoring transaction was reverted');
    // The library also returns the result of a transaction that replaced this one: only the event with this root counts.
    if (rc?.transactionHash && !rc.logs?.some((x: any) => x.address.toLowerCase() === this.info.anchor!.toLowerCase() && String(x.topics[2]).toLowerCase() === root.toLowerCase())) throw new Error('the anchoring transaction was replaced by another one');
    log({ event: 'anchor', batch: leaves, chain: this.info.network });
    return hash;
  }

  recordAttestation(a: Parameters<Chain['sendRecord']>[0]): Promise<Hex> { return inTurn(() => this.sendRecord(a)); }
  private async sendRecord(a: { measurement: Hex; quoteHash: Hex; composeHash: Hex; mrtd: Hex; provider: string; model: string; verifiedAt: number }): Promise<Hex> {
    if (!this.wallet || !this.info.registry) throw new Error('chain not writable');
    const hash = await this.wallet.writeContract({ address: this.info.registry, abi: REGISTRY_ABI, functionName: 'recordOffchain', args: [a.measurement, a.quoteHash, a.composeHash, a.mrtd, a.provider, a.model, BigInt(a.verifiedAt)], chain: undefined, account: this.wallet.account! });
    await this.pub!.waitForTransactionReceipt({ hash, timeout: 120_000 });
    log({ event: 'registry_record', model: a.model, chain: this.info.network });
    return hash;
  }

  async lookup(measurement: Hex) {
    if (!this.pub || !this.info.registry) return undefined;
    const [r, id, found] = await this.pub.readContract({ address: this.info.registry, abi: REGISTRY_ABI, functionName: 'latest', args: [measurement] }) as any;
    return found ? { ...r, id: Number(id), verifiedAt: Number(r.verifiedAt), method: Number(r.method) } : undefined;
  }
}

/** Picks Base Sepolia if a deployment + funded key exist, else an anvil fork if reachable, else none. */
export async function detectChain(opts: { privateKey?: Hex; deploymentsDir: string; anvilRpc?: string; baseRpc?: string }): Promise<Chain> {
  const read = (n: string): Deployment | undefined => { const p = `${opts.deploymentsDir}/${n}.json`; return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : undefined; };
  const base = read('base-sepolia');
  const baseRpc = opts.baseRpc ?? 'https://sepolia.base.org';
  if (base && opts.privateKey) {
    try {
      const pub = createPublicClient({ chain: baseSepolia, transport: http(baseRpc) });
      if ((await pub.getChainId()) === 84532 && (await pub.getBytecode({ address: base.anchor }))) {
        return new Chain({ network: 'base-sepolia', chainId: 84532, rpc: baseRpc, explorer: 'https://sepolia.basescan.org', registry: base.registry, anchor: base.anchor, note: 'Base Sepolia testnet (public)' }, opts.privateKey);
      }
    } catch { /* fall through */ }
  }
  const fork = read('anvil-fork');
  if (fork && opts.anvilRpc) {
    try {
      const pub = createPublicClient({ transport: http(opts.anvilRpc) });
      if ((await pub.getChainId()) === 84532 && (await pub.getBytecode({ address: fork.anchor }))) {
        return new Chain({ network: 'anvil-fork', chainId: 84532, rpc: opts.anvilRpc, registry: fork.registry, anchor: fork.anchor, note: 'Local anvil fork of Base Sepolia (NOT public): testnet key not funded yet' }, opts.privateKey);
      }
    } catch { /* fall through */ }
  }
  return new Chain({ network: 'none', chainId: 84532, note: 'Not anchored yet: testnet key not funded. Receipts are queued and will be anchored on Base Sepolia once funded.' });
}
