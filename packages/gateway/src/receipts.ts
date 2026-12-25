// Receipt signing + Merkle batching. Stores only receipt hashes (no content, no IPs, no timestamps beyond batch).
import fs from 'node:fs';
import { privateKeyToAccount } from 'viem/accounts';
import type { Hex } from 'viem';
import { json, type Handler } from './types.ts';
import { buildTree, ANCHOR_CHAINS, BASE_MAINNET, BASE_SEPOLIA, type AnchorList } from '../../attest/src/anchorCheck.ts';
import { leafOf, receiptHash, receiptCoreError, type ReceiptCore } from '../../attest/src/receipt.ts';
import type { Chain } from './chain.ts';
import { pqKeypair, pqSign, pqKeyId } from '../../attest/src/pqsig.ts';
import { hexToBytes, randomBytes } from '../../attest/src/bytes.ts';
import { log } from './log.ts';
import type { SeenSignatures } from './sigSeen.ts';
import type { OwnTests } from './ownTests.ts';

export interface Batch { batch: number; root: string; leaves: string[]; createdAt: string; /** U-count: receipts of r0's own tests in it (absent on batches closed before the count began) */ own?: number; /** X402-notary: notary entries in it (leaves that are not receipts; not counted on the chain) */ notary?: number; /** transaction sent, result not seen yet */ sent?: string; anchored?: { network: string; txHash: string; chainId: number; contract: string; block?: number; batch?: number } }

export { buildTree };

/** Networks whose anchoring is final: a batch anchored there is never sent again (MAIN1: Base Sepolia is history). */
export const PUBLIC_NETWORKS: Record<string, number> = { base: BASE_MAINNET, 'base-sepolia': BASE_SEPOLIA };
const networkOf = (chainId: number) => Object.keys(PUBLIC_NETWORKS).find((n) => PUBLIC_NETWORKS[n] === chainId);

export class ReceiptBook {
  private pending: string[] = [];
  private pendingOwn = new Set<string>(); // U-count: pending leaves of r0's own tests
  private pendingNotary = new Set<string>(); // X402-notary: pending leaves that are notary entries, not receipts
  private known = new Set<string>(); // every leaf, pending or in a batch
  private batches: Batch[] = [];
  /** Per public network: every receipt signed up to then is anchored (on that network or an earlier one). */
  private upTo: Record<string, number> = {};
  /** Set by the server: when the next anchoring round is due. */
  nextAt: () => number = () => Date.now() + 3600_000;
  /** U-receiptkey: when set, a core's enclave signature must be one fetched from the provider through r0. */
  seenSignatures?: SeenSignatures;
  /** U-count: tells receipts of r0's own test requests apart (ownTests.ts). */
  ownTests?: OwnTests;
  private account;
  private pq: { publicKey: Uint8Array; secretKey: Uint8Array };
  /** pqSeedHex: 32-byte seed of the ML-DSA-65 receipt key (random if omitted, e.g. in tests). */
  constructor(private dir: string, privateKey: Hex, private chain: () => Chain, pqSeedHex?: string) {
    this.account = privateKeyToAccount(privateKey);
    this.pq = pqKeypair(pqSeedHex ? hexToBytes(pqSeedHex) : randomBytes(32));
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const p = `${dir}/receipts.json`;
    if (fs.existsSync(p)) {
      const j = JSON.parse(fs.readFileSync(p, 'utf8')); this.pending = j.pending ?? []; this.batches = j.batches ?? []; this.pendingOwn = new Set(j.pendingOwn ?? []); this.pendingNotary = new Set(j.pendingNotary ?? []);
      // Files from before MAIN1 hold one number: the Base Sepolia one.
      this.upTo = j.upToBy ?? (typeof j.upTo === 'number' ? { 'base-sepolia': j.upTo } : {});
    }
    for (const l of [...this.pending, ...this.batches.flatMap((b) => b.leaves)]) this.known.add(l);
  }
  get signer() { return this.account.address; }
  /** EIP-191 signature over a text message with the receipt key (used for key-log heads). */
  signText(message: string): Promise<string> { return this.account.signMessage({ message }); }
  get pqKeyId() { return pqKeyId(this.pq.publicKey); }
  /** Replaced in one step: a stop in the middle of writing must not leave half a file. */
  private save() { const p = `${this.dir}/receipts.json`; fs.writeFileSync(p + '.new', JSON.stringify({ pending: this.pending, pendingOwn: [...this.pendingOwn], pendingNotary: [...this.pendingNotary], batches: this.batches, upToBy: this.upTo }), { mode: 0o600 }); fs.renameSync(p + '.new', p); }

  async sign(core: ReceiptCore, own = false) {
    const rh = receiptHash(core) as Hex;
    const signature = await this.account.signMessage({ message: { raw: rh } });
    const leaf = leafOf(rh);
    if (!this.known.has(leaf)) { this.known.add(leaf); this.pending.push(leaf); if (own) this.pendingOwn.add(leaf); this.save(); }
    return { receiptHash: rh, r0: { signer: this.account.address, signature }, r0pq: pqSign(rh, this.pq), leaf };
  }

  /** X402-notary: adds a notary leaf (attest/src/notary.ts notaryLeaf) to the next batch. 'known' when that leaf is
   *  already pending or in a batch (the earlier one stands). */
  addNotary(leaf: string): 'added' | 'known' {
    leaf = leaf.toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(leaf)) throw new Error('bad leaf');
    if (this.known.has(leaf)) return 'known';
    this.known.add(leaf); this.pending.push(leaf); this.pendingNotary.add(leaf); this.save();
    return 'added';
  }

  /** Closes the pending batch and anchors every unanchored batch if the chain is writable. */
  async anchor(): Promise<void> {
    const closed = Date.now();
    if (this.pending.length) {
      const { root } = buildTree(this.pending);
      this.batches.push({ batch: this.batches.length, root, leaves: [...this.pending].sort(), createdAt: new Date().toISOString().slice(0, 13), own: this.pending.filter((l) => this.pendingOwn.has(l)).length, notary: this.pending.filter((l) => this.pendingNotary.has(l)).length });
      this.pending = [];
      this.pendingOwn.clear();
      this.pendingNotary.clear();
      this.save();
    }
    const c = this.chain();
    if (!c.writable) return;
    for (const b of this.batches) {
      if (b.anchored && (b.anchored.network === c.info.network || PUBLIC_NETWORKS[b.anchored.network])) continue;
      try {
        // A restart between sending and the answer must not send the same root twice: the contract refuses that, and
        // the refused batch would hold back every later one.
        const done = b.sent && await c.anchoredTx(b.root as Hex, b.sent as Hex);
        // X402-notary: the count on the chain is receipts only, so notary entries never add to receipt totals
        const tx = done || await c.anchorRoot(b.root as Hex, b.leaves.length - (b.notary ?? 0), (h) => { b.sent = h; this.save(); });
        delete b.sent;
        b.anchored = { network: c.info.network, txHash: tx, chainId: c.info.chainId, contract: c.info.anchor! };
        this.save();
      } catch (e: any) { log({ event: 'anchor_error', reason: String(e?.shortMessage ?? e?.message ?? e).slice(0, 80) }); return; }
    }
    await this.locate();
    if (PUBLIC_NETWORKS[c.info.network]) this.upTo[c.info.network] = closed;
    this.save();
  }

  /** Where each batch is on the chain, so that others can look it up without searching. Reads only; also run at start,
   *  because batches from before X2 do not have it. */
  async locate(): Promise<void> {
    const c = this.chain();
    let found = false;
    for (const b of this.batches) if (b.anchored?.network === c.info.network && PUBLIC_NETWORKS[c.info.network] && b.anchored.block === undefined) {
      try { const at = await c.anchoredWhere(b.anchored.txHash as Hex, b.root as Hex); if (at) { Object.assign(b.anchored, at); found = true; } } catch { /* next round */ }
    }
    if (found) this.save();
  }

  /** X2: every anchored batch with all its leaves: the same answer for everyone, so asking for it says nothing about
   *  which receipt is being checked. A leaf is a double hash of a receipt that holds salted hashes only. */
  /** One list per chain. The Base Sepolia list is the default (copies of the app and r0.mjs from before MAIN1 ask
   *  for it without naming a chain); its upTo stays where it was when anchoring moved to Base mainnet. The mainnet
   *  list's upTo is never earlier than the Sepolia one: every receipt up to then is in one of the two lists. */
  list(chainId: number = BASE_SEPOLIA): AnchorList {
    const network = networkOf(chainId) ?? 'base-sepolia';
    const upTo = network === 'base' ? Math.max(this.upTo.base ?? 0, this.upTo['base-sepolia'] ?? 0) : this.upTo[network] ?? 0;
    return { v: 1, chainId: PUBLIC_NETWORKS[network], contract: ANCHOR_CHAINS[PUBLIC_NETWORKS[network]].contract, upTo, nextAt: this.nextAt(),
      batches: this.batches.filter((b) => b.anchored?.network === network).map((b) => ({ leaves: b.leaves, tx: b.anchored!.txHash, ...(b.anchored!.block !== undefined ? { block: b.anchored!.block, batch: b.anchored!.batch } : {}), ...(b.own !== undefined ? { own: b.own } : {}), ...(b.notary ? { notary: b.notary } : {}) })) };
  }

  proof(leaf: string) {
    leaf = leaf.toLowerCase();
    if (this.pending.includes(leaf)) return { status: 'pending' as const };
    const b = this.batches.find((x) => x.leaves.includes(leaf));
    if (!b) return { status: 'unknown' as const };
    const { root, proofs } = buildTree(b.leaves);
    return { status: b.anchored ? 'anchored' as const : 'batched' as const, batch: b.batch, root, proof: proofs.get(leaf)!, anchored: b.anchored };
  }

  routes(): Record<string, Handler> {
    return {
      'POST /receipts': async (r) => {
        let core: ReceiptCore;
        try { core = JSON.parse(new TextDecoder().decode(r.body)); } catch { return json(400, { error: 'bad json' }); }
        if (JSON.stringify(core ?? null).length > 8000) return json(413, { error: 'too large' });
        // A receipt must never carry content: only fixed fields, each with a fixed format.
        const err = receiptCoreError(core);
        if (err) return json(400, { error: err });
        // A receipt dated later than now would claim a time r0 never saw (and the newer rules of RECEIPT_KEY_RULE).
        if (Date.parse(core.answeredAt) > Date.now() + 600_000 || Date.parse(core.verifiedAt) > Date.now() + 600_000) return json(400, { error: 'dated in the future' });
        // Otherwise anyone could sign a made-up "enclave" signature with a key of their own and have r0 sign it.
        if (core.enclaveSig && this.seenSignatures && !this.seenSignatures.has(core.enclaveSig)) return json(400, { error: 'enclave signature was not fetched from the provider through r0' });
        return json(200, await this.sign(core, !!this.ownTests?.isOwn(core.requestHash)));
      },
      'GET /receipts/batches': async (r) => {
        const c = r.query.get('chain');
        if (c !== null && !networkOf(Number(c))) return json(400, { error: 'chain must be 8453 (Base) or 84532 (Base Sepolia)' });
        return json(200, this.list(c === null ? BASE_SEPOLIA : Number(c)), { 'cache-control': 'max-age=60', 'access-control-allow-origin': '*' });
      },
      // For copies of r0.mjs from before X2.
      'GET /receipts/proof': async (r) => {
        const leaf = r.query.get('leaf') ?? '';
        if (!/^0x[0-9a-fA-F]{64}$/.test(leaf)) return json(400, { error: 'bad leaf' });
        return json(200, { ...this.proof(leaf), chain: this.chain().info, signer: this.signer });
      },
    };
  }
}
