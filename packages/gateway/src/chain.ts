// Onchain side: attestation registry records + receipt Merkle anchoring.
// MAIN1 (owner decision i): Base mainnet (8453) when its deployment and the hot key exist; every mainnet transaction
// is priced first and must fit the daily spend limit (spendGuard.ts). Otherwise Base Sepolia (84532), then a local
// anvil fork if one is reachable, else batches are queued.
import { createPublicClient, createWalletClient, http, keccak256, type Hex, type Address, parseAbi, defineChain, encodeFunctionData } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base as baseMainnet, baseSepolia } from 'viem/chains';
import { estimateL1Fee } from 'viem/op-stack';
import { costOf, ethText, ownerNote, type SpendGuard } from './spendGuard.ts';
import fs from 'node:fs';
import { log } from './log.ts';
import { inTurn } from './sendQueue.ts';
import { operatorSuffix, withSuffix } from './builderCode.ts';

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
  network: 'base' | 'base-sepolia' | 'anvil-fork' | 'none';
  chainId: number;
  rpc?: string;
  explorer?: string;
  registry?: Address;
  anchor?: Address;
  note: string;
}

/** What a replacement of a sent transaction needs: its number and the fees it offered (decimal wei strings). */
export interface Sent { nonce: number; maxFee: string; tip: string }

export interface Deployment { chainId: number; registry: Address; anchor: Address; deployer: Address; network: string; blockNumber?: number; txs?: Record<string, string>; owner?: Address; operator?: Address }

function gweiToWei(v: string | undefined, dflt: bigint): bigint {
  if (v === undefined || !/^\d{1,6}(\.\d{1,9})?$/.test(v)) return dflt;
  const [i, f = ''] = v.split('.');
  return BigInt(i) * 1_000_000_000n + BigInt((f + '000000000').slice(0, 9));
}

export class Chain {
  info: ChainInfo;
  private wallet?: any;
  pub?: any;
  /** Mainnet only: the daily limit, and where to tell the owner when it stops a transaction. */
  private guard?: SpendGuard;
  private ownerTodo?: string;
  constructor(info: ChainInfo, privateKey?: Hex, spend?: { guard: SpendGuard; ownerTodo?: string }) {
    this.info = info;
    this.guard = spend?.guard;
    this.ownerTodo = spend?.ownerTodo;
    if (info.network === 'none' || !info.rpc) return;
    if (info.network === 'base' && !this.guard) throw new Error('Base mainnet needs the daily spend guard');
    const chain = info.network === 'base' ? defineChain({ ...baseMainnet, rpcUrls: { default: { http: [info.rpc] } } })
      : info.network === 'base-sepolia' ? baseSepolia : defineChain({ ...baseSepolia, id: 84532, name: 'anvil fork of Base Sepolia', rpcUrls: { default: { http: [info.rpc] } } });
    this.pub = createPublicClient({ chain, transport: http(info.rpc) });
    if (privateKey) this.wallet = createWalletClient({ chain, transport: http(info.rpc), account: privateKeyToAccount(privateKey) });
  }
  /** B-code: the Base Builder Code suffix appended to every anchor and registry transaction ('' = off). */
  suffix: Hex | '' = operatorSuffix();
  get writable() { return !!this.wallet && !!this.info.anchor; }
  /** C1: anchoring waits for a later round while the latest block's base fee is above this (default 0.5 gwei; Base
   *  Sepolia normally sits near 0.001 gwei). R0_ANCHOR_MAX_GWEI overrides it. */
  maxGasWei: bigint = gweiToWei(process.env.R0_ANCHOR_MAX_GWEI, 500_000_000n);
  /** How long a send waits for its block before the round gives up (the next round looks again or replaces it). */
  waitMs = 120_000;

  /** The sent transaction if the root is onchain already (then nothing has to be sent again). */
  async anchoredTx(root: Hex, sent: Hex): Promise<Hex | undefined> {
    if (!this.pub || !this.info.anchor) return undefined;
    const at = await this.pub.readContract({ address: this.info.anchor, abi: ANCHOR_ABI, functionName: 'anchoredAt', args: [root] }) as bigint;
    return at > 0n ? sent : undefined;
  }

  /** True when this root is onchain already, whoever sent it. */
  async isAnchored(root: Hex): Promise<boolean> {
    if (!this.pub || !this.info.anchor) return false;
    return (await this.pub.readContract({ address: this.info.anchor, abi: ANCHOR_ABI, functionName: 'anchoredAt', args: [root] }) as bigint) > 0n;
  }

  /** Block and batch number of an anchoring transaction, from its own event. */
  async anchoredWhere(tx: Hex, root: Hex): Promise<{ block: number; batch: number } | undefined> {
    if (!this.pub?.getTransactionReceipt || !this.info.anchor) return undefined;
    const rc = await this.pub.getTransactionReceipt({ hash: tx });
    const l = rc.logs.find((x: any) => x.address.toLowerCase() === this.info.anchor!.toLowerCase() && String(x.topics[2]).toLowerCase() === root.toLowerCase());
    return l ? { block: Number(rc.blockNumber), batch: Number(BigInt(l.topics[1])) } : undefined;
  }

  /** ANCHOR-1min (2): where a sent transaction is. 'pending' = the node holds it but it is not in a block yet;
   *  'unknown' = no node knows it (dropped, or not propagated yet). */
  async txStatus(hash: Hex): Promise<'success' | 'reverted' | 'pending' | 'unknown'> {
    if (!this.pub) return 'unknown';
    try { const rc = await this.pub.getTransactionReceipt({ hash }); if (rc) return rc.status === 'success' ? 'success' : 'reverted'; }
    catch (e: any) { if (!/not.?found|could not be found/i.test(String(e?.name ?? '') + String(e?.message ?? ''))) throw e; }
    try { const t = await this.pub.getTransaction({ hash }); if (t) return t.blockNumber ? 'success' : 'pending'; }
    catch (e: any) { if (!/not.?found|could not be found/i.test(String(e?.name ?? '') + String(e?.message ?? ''))) throw e; }
    return 'unknown';
  }
  /** Transactions of the operator key already in blocks (the next free number). */
  async minedCount(): Promise<number> {
    if (!this.pub || !this.wallet) return 0;
    return Number(await this.pub.getTransactionCount({ address: this.wallet.account.address, blockTag: 'latest' }));
  }
  /** A send whose block was found in a later round (its own wait had timed out): its real cost replaces the
   *  reservation (recording the same hash twice counts once). */
  async recordCost(hash: Hex, what = 'anchor'): Promise<void> {
    if (this.info.network !== 'base' || !this.pub) return;
    const rc = await this.pub.getTransactionReceipt({ hash });
    if (rc) this.guard!.record(hash, costOf(rc), what);
  }
  /** Sends that never made it into a block (another transaction with the same number did): their reservations go. */
  forget(hashes: string[]) { if (this.info.network === 'base') for (const h of hashes) try { this.guard!.release(h); } catch { /* fail closed: still counted */ } }

  /** `replace`: send again with the same transaction number and higher fees, so that only one of the two can land
   *  (a stuck transaction is replaced, never followed by a second one with the same root). `onSent` gets the hash before
   *  the broadcast, with what a replacement needs. Resolves to the hash of the transaction that landed. */
  anchorRoot(root: Hex, leaves: number, onSent?: (tx: Hex, sent?: Sent) => void, replace?: Sent): Promise<Hex> { return inTurn(() => this.sendAnchor(root, leaves, onSent, replace)); }
  private async sendAnchor(root: Hex, leaves: number, onSent?: (tx: Hex, sent?: Sent) => void, replace?: Sent): Promise<Hex> {
    if (!this.wallet || !this.info.anchor) throw new Error('chain not writable');
    const gas: bigint = (await this.pub!.getBlock({ blockTag: 'latest' })).baseFeePerGas ?? 0n;
    if (gas > this.maxGasWei) { log({ event: 'anchor_wait', reason: 'gas price above cap', chain: this.info.network }); throw new Error('gas price above cap; retry next round'); }
    const hash = await this.send(this.info.anchor, ANCHOR_ABI, 'anchor', [root, leaves], 'anchor', onSent, replace);
    const rc = await this.settle(hash, 'anchor');
    if (rc?.status === 'reverted') throw new Error('the anchoring transaction was reverted');
    // The library also returns the result of a transaction that replaced this one: only the event with this root counts.
    if (rc?.transactionHash && !rc.logs?.some((x: any) => x.address.toLowerCase() === this.info.anchor!.toLowerCase() && String(x.topics[2]).toLowerCase() === root.toLowerCase())) throw new Error('the anchoring transaction was replaced by another one');
    log({ event: 'anchor', batch: leaves, chain: this.info.network });
    return (rc?.transactionHash ?? hash) as Hex;
  }

  recordAttestation(a: Parameters<Chain['sendRecord']>[0]): Promise<Hex> { return inTurn(() => this.sendRecord(a)); }
  private async sendRecord(a: { measurement: Hex; quoteHash: Hex; composeHash: Hex; mrtd: Hex; provider: string; model: string; verifiedAt: number }): Promise<Hex> {
    if (!this.wallet || !this.info.registry) throw new Error('chain not writable');
    const hash = await this.send(this.info.registry, REGISTRY_ABI, 'recordOffchain', [a.measurement, a.quoteHash, a.composeHash, a.mrtd, a.provider, a.model, BigInt(a.verifiedAt)], 'record');
    const rc = await this.settle(hash, 'record');
    if (rc?.status === 'reverted') throw new Error('the record transaction was reverted');
    log({ event: 'registry_record', model: a.model, chain: this.info.network });
    return hash;
  }

  /** Sends one call to r0's own contract. On mainnet it is priced first (execution at the max fee + L1 data fee) and
   *  refused when today's limit would be passed; the owner gets a note and the work waits for the next round. */
  private async send(address: Address, abi: any, functionName: string, args: unknown[], what: string, onSigned?: (tx: Hex, sent?: Sent) => void, replace?: Sent): Promise<Hex> {
    if (this.info.network !== 'base' && !replace) { const h: Hex = await this.wallet.writeContract({ address, abi, functionName, args, chain: undefined, account: this.wallet.account!, ...(this.suffix ? { dataSuffix: this.suffix } : {}) }); onSigned?.(h); return h; }
    const account = this.wallet.account!;
    const data = withSuffix(encodeFunctionData({ abi, functionName, args } as any), this.suffix);
    const [gas, est0]: [bigint, { maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint }] = await Promise.all([this.pub.estimateGas({ account, to: address, data, ...(replace ? { blockTag: 'latest' } : {}) }), this.pub.estimateFeesPerGas()]);
    // A replacement is priced against the last block: in the pending state its own root is already in (some nodes).
    // A replacement must pay clearly more than the one it replaces (nodes ask for at least 10% on both fees).
    const bump = (now: bigint | undefined, was: string | undefined) => { const w = was ? BigInt(was) : 0n; const b = w + w / 4n + 1n; return now === undefined || now < b ? b : now; };
    const fees = replace ? { maxFeePerGas: bump(est0.maxFeePerGas, replace.maxFee), maxPriorityFeePerGas: bump(est0.maxPriorityFeePerGas, replace.tip) } : est0;
    if (this.info.network !== 'base') {
      const req = await this.wallet.prepareTransactionRequest({ account, to: address, data, gas: gas + gas / 5n, nonce: replace!.nonce, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas });
      const raw: Hex = await this.wallet.signTransaction({ ...req, account });
      const h = keccak256(raw);
      onSigned?.(h, { nonce: req.nonce, maxFee: String(req.maxFeePerGas ?? 0n), tip: String(req.maxPriorityFeePerGas ?? 0n) });
      await this.wallet.sendRawTransaction({ serializedTransaction: raw });
      return h;
    }
    const l1: bigint = await estimateL1Fee(this.pub, { account, to: address, data, chain: this.pub.chain } as any).catch(() => 10_000_000_000_000n);
    // The limit is checked against the most the transaction can cost: the gas limit actually sent (estimate + 20%)
    // at the max fee, plus the L1 data fee.
    const gasLimit = gas + gas / 5n;
    const est = gasLimit * (fees.maxFeePerGas ?? 0n) + l1;
    if (!this.guard!.allows(est)) {
      let spent = 'unknown: the ledger cannot be read';
      try { spent = `${ethText(this.guard!.spentToday())} ETH`; } catch { /* fail closed below */ }
      if (this.ownerTodo) ownerNote(this.ownerTodo, 'mainnet-limit', `Base mainnet: the daily limit stopped a transaction`
        + `\n\nThe ${what} transaction (about ${ethText(est)} ETH) would take today's spending past ${ethText(this.guard!.limitWei)} ETH`
        + ` (spent so far: ${spent}). Nothing was sent; receipts stay queued and go out after midnight UTC.`
        + ` If this happens often, the limit needs a new owner decision.`);
      log({ event: 'anchor_wait', reason: 'daily spend limit', chain: 'base' });
      throw new Error('daily spend limit reached; retry tomorrow');
    }
    // Sign first, reserve under the signed hash, then broadcast: a crash after the broadcast can no longer leave a
    // sent transaction out of the day's count. A failed broadcast keeps its reservation (it may still have reached a
    // node); the estimate is small and counts only for today.
    const req = await this.wallet.prepareTransactionRequest({ account, to: address, data, gas: gasLimit, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas, ...(replace ? { nonce: replace.nonce } : {}) });
    const serializedTransaction: Hex = await this.wallet.signTransaction({ ...req, account });
    const hash = keccak256(serializedTransaction);
    this.guard!.reserve(hash, est);
    // The caller stores the hash before the broadcast too: after a crash it asks the chain about this root instead
    // of sending it again (the contract refuses a root twice, and that refusal would hold back every later batch).
    onSigned?.(hash, { nonce: req.nonce, maxFee: String(req.maxFeePerGas ?? 0n), tip: String(req.maxPriorityFeePerGas ?? 0n) });
    const sent: Hex = await this.wallet.sendRawTransaction({ serializedTransaction });
    if (sent.toLowerCase() !== hash.toLowerCase()) throw new Error('the node returned another transaction hash');
    return hash;
  }

  /** Waits for the transaction; on mainnet its real cost replaces the reservation. */
  private async settle(hash: Hex, what: string) {
    const rc = await this.pub!.waitForTransactionReceipt({ hash, timeout: this.waitMs });
    // A replacement that landed instead of this one is recorded under its own hash.
    if (this.info.network === 'base' && rc) this.guard!.record(rc.transactionHash ?? hash, costOf(rc), what);
    return rc;
  }

  async lookup(measurement: Hex) {
    if (!this.pub || !this.info.registry) return undefined;
    const [r, id, found] = await this.pub.readContract({ address: this.info.registry, abi: REGISTRY_ABI, functionName: 'latest', args: [measurement] }) as any;
    return found ? { ...r, id: Number(id), verifiedAt: Number(r.verifiedAt), method: Number(r.method) } : undefined;
  }
}

/** Picks Base Sepolia if a deployment + funded key exist, else an anvil fork if reachable, else none. */
export async function detectChain(opts: { privateKey?: Hex; deploymentsDir: string; anvilRpc?: string; baseRpc?: string;
  /** MAIN1: the hot key, its node and the daily limit; with all three and base.json, anchoring goes to Base mainnet. */
  mainnet?: { privateKey?: Hex; rpc?: string; guard: SpendGuard; ownerTodo?: string } }): Promise<Chain> {
  const read = (n: string): Deployment | undefined => { const p = `${opts.deploymentsDir}/${n}.json`; return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : undefined; };
  const main = read('base');
  if (main && opts.mainnet?.privateKey) {
    const rpc = opts.mainnet.rpc ?? 'https://mainnet.base.org';
    try {
      const pub = createPublicClient({ chain: baseMainnet, transport: http(rpc) });
      const me = privateKeyToAccount(opts.mainnet.privateKey).address;
      if ((await pub.getChainId()) === 8453 && (await pub.getBytecode({ address: main.anchor })) && (!main.operator || main.operator.toLowerCase() === me.toLowerCase())) {
        return new Chain({ network: 'base', chainId: 8453, rpc, explorer: 'https://basescan.org', registry: main.registry, anchor: main.anchor, note: 'Base mainnet (public)' }, opts.mainnet.privateKey, opts.mainnet);
      }
    } catch { /* fall through */ }
  }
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
