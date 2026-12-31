// Receipt signing + Merkle batching. Stores only receipt hashes (no content, no IPs, no timestamps beyond batch).
import fs from 'node:fs';
import { createHash, timingSafeEqual } from 'node:crypto';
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

export interface Batch { batch: number; root: string; leaves: string[]; createdAt: string; /** U-count: receipts of r0's own tests in it (absent on batches closed before the count began) */ own?: number; /** X402-notary: notary entries in it (leaves that are not receipts; not counted on the chain) */ notary?: number; /** PHALA-shield: Shielded records in it (not receipts; not counted on the chain) */ shielded?: number; /** MAIL-batch: r0 mail leaves in it (book heads and proof marks; not receipts, not counted on the chain) */ mail?: number; /** transaction sent, result not seen yet */ sent?: string; /** ANCHOR-1min: every transaction sent for this root (a replacement keeps the number) */ sentAll?: string[]; sentAt?: number; sentWith?: { nonce: number; maxFee: string; tip: string }; /** unix ms the batch was closed (absent before ANCHOR-1min) */ closedAt?: number; anchored?: { network: string; txHash: string; chainId: number; contract: string; block?: number; batch?: number; /** REVIEW-B: unix s when r0 saw the transaction mined (absent before 2026-12-28) */ at?: number } }

export { buildTree };

/** Networks whose anchoring is final: a batch anchored there is never sent again (MAIN1: Base Sepolia is history). */
export const PUBLIC_NETWORKS: Record<string, number> = { base: BASE_MAINNET, 'base-sepolia': BASE_SEPOLIA };
const networkOf = (chainId: number) => Object.keys(PUBLIC_NETWORKS).find((n) => PUBLIC_NETWORKS[n] === chainId);

export class ReceiptBook {
  private pending: string[] = [];
  private pendingOwn = new Set<string>(); // U-count: pending leaves of r0's own tests
  private pendingNotary = new Set<string>(); // X402-notary: pending leaves that are notary entries, not receipts
  private pendingShielded = new Set<string>(); // PHALA-shield: pending leaves that are Shielded records
  private pendingMail = new Set<string>(); // MAIL-batch: pending leaves from r0 mail
  private known = new Set<string>(); // every leaf, pending or in a batch
  private batches: Batch[] = [];
  /** Per public network: every receipt signed up to then is anchored (on that network or an earlier one). */
  private upTo: Record<string, number> = {};
  /** Set by the server: when the next anchoring round is due. */
  nextAt: () => number = () => Math.ceil((Date.now() + 1) / 60_000) * 60_000;
  /** Set by the server: the planned time of the next round, stable between calls (for the public list and its ETag). */
  dueAt: () => number = () => this.nextAt();
  /** Set by the server: the interval between rounds now (ANCHOR-1min: a minute; longer near the day's spend limit). */
  every: () => number = () => 60_000;
  /** U-receiptkey: when set, a core's enclave signature must be one fetched from the provider through r0. */
  seenSignatures?: SeenSignatures;
  /** U-count: tells receipts of r0's own test requests apart (ownTests.ts). */
  ownTests?: OwnTests;
  /** MAIL-batch: the r0 mail engine's token for POST /receipts/mail; the route answers 404 while it is unset */
  mailToken?: string;
  private account;
  private pq: { publicKey: Uint8Array; secretKey: Uint8Array };
  /** pqSeedHex: 32-byte seed of the ML-DSA-65 receipt key (random if omitted, e.g. in tests). */
  constructor(private dir: string, privateKey: Hex, private chain: () => Chain, pqSeedHex?: string) {
    this.account = privateKeyToAccount(privateKey);
    this.pq = pqKeypair(pqSeedHex ? hexToBytes(pqSeedHex) : randomBytes(32));
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const p = `${dir}/receipts.json`;
    if (fs.existsSync(p)) {
      const j = JSON.parse(fs.readFileSync(p, 'utf8')); this.pending = j.pending ?? []; this.batches = j.batches ?? []; this.pendingOwn = new Set(j.pendingOwn ?? []); this.pendingNotary = new Set(j.pendingNotary ?? []); this.pendingShielded = new Set(j.pendingShielded ?? []); this.pendingMail = new Set(j.pendingMail ?? []);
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
  private save() { const p = `${this.dir}/receipts.json`; fs.writeFileSync(p + '.new', JSON.stringify({ pending: this.pending, pendingOwn: [...this.pendingOwn], pendingNotary: [...this.pendingNotary], pendingShielded: [...this.pendingShielded], ...(this.pendingMail.size ? { pendingMail: [...this.pendingMail] } : {}), batches: this.batches, upToBy: this.upTo }), { mode: 0o600 }); fs.renameSync(p + '.new', p); }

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

  /** PHALA-shield: adds a Shielded record leaf (attest/src/shieldRecord.ts recordLeaf) to the next batch, counted apart. */
  addShielded(leaf: string): 'added' | 'known' {
    leaf = leaf.toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(leaf)) throw new Error('bad leaf');
    if (this.known.has(leaf)) return 'known';
    this.known.add(leaf); this.pending.push(leaf); this.pendingShielded.add(leaf); this.save();
    return 'added';
  }

  /** MAIL-batch: adds r0 mail leaves (book heads, proof marks) to the next batch, counted apart. Bad leaves throw
   *  before anything is added; leaves already known are skipped. Returns how many were new. */
  addMail(leaves: string[]): number {
    const ls = leaves.map((l) => String(l).toLowerCase());
    if (ls.some((l) => !/^0x[0-9a-f]{64}$/.test(l))) throw new Error('bad leaf');
    let n = 0;
    for (const l of ls) if (!this.known.has(l)) { this.known.add(l); this.pending.push(l); this.pendingMail.add(l); n++; }
    if (n) this.save();
    return n;
  }
  /** Set by the server: called right after a batch is on the chain (ANCHOR-1min (4): the public list files at once). */
  onAnchored?: () => void;
  /** ANCHOR-1min (2): a sent transaction that is still not in a block after this long is replaced. */
  stuckMs = 120_000;

  /** One round (ANCHOR-1min): at most one transaction. New receipts become a batch only when no earlier batch is still
   *  waiting, so that receipts made while a transaction is slow go out together in the next one. Resolves to true when
   *  something changed (and was saved); an empty round changes nothing and writes no file. */
  async anchor(): Promise<boolean> {
    const c = this.chain();
    const open = () => this.batches.find((b) => !(b.anchored && (b.anchored.network === c.info.network || PUBLIC_NETWORKS[b.anchored.network])));
    let changed = false;
    if (this.pending.length && !open()) {
      const { root } = buildTree(this.pending);
      this.batches.push({ batch: this.batches.length, root, leaves: [...this.pending].sort(), createdAt: new Date().toISOString().slice(0, 13), closedAt: Date.now(), own: this.pending.filter((l) => this.pendingOwn.has(l)).length, notary: this.pending.filter((l) => this.pendingNotary.has(l)).length, ...(this.pending.some((l) => this.pendingShielded.has(l)) ? { shielded: this.pending.filter((l) => this.pendingShielded.has(l)).length } : {}), ...(this.pending.some((l) => this.pendingMail.has(l)) ? { mail: this.pending.filter((l) => this.pendingMail.has(l)).length } : {}) });
      this.pending = [];
      this.pendingOwn.clear();
      this.pendingNotary.clear(); this.pendingShielded.clear(); this.pendingMail.clear();
      this.save();
      changed = true;
    }
    const b = open();
    if (!c.writable || !b) {
      // Nothing waits: every receipt signed up to now is on the chain (kept in memory; saved with the next change).
      if (!b && !this.pending.length && PUBLIC_NETWORKS[c.info.network] && c.writable) this.upTo[c.info.network] = Date.now();
      return changed;
    }
    try {
      const tx = await this.sendOnce(b, c);
      if (!tx) { if (changed) this.save(); return changed; } // still on its way: looked at again next round
      const lost = (b.sentAll ?? []).filter((h) => h !== tx);
      delete b.sent; delete b.sentAll; delete b.sentAt; delete b.sentWith;
      b.anchored = { network: c.info.network, txHash: tx, chainId: c.info.chainId, contract: c.info.anchor!, at: Math.floor(Date.now() / 1000) };
      c.forget?.(lost);
      if (PUBLIC_NETWORKS[c.info.network] && !open()) this.upTo[c.info.network] = b.closedAt ?? Date.parse(b.createdAt + ':00:00Z');
      this.save();
      await this.locate();
      this.onAnchored?.();
      return true;
    } catch (e: any) {
      log({ event: 'anchor_error', reason: String(e?.shortMessage ?? e?.message ?? e).slice(0, 80) });
      return true;
    }
  }

  /** Sends this batch's root, or finds out what became of the transaction sent for it before (also across a restart):
   *  the same root is never sent twice while an earlier send can still land. Returns the hash that put it on the
   *  chain, or undefined while that is not known yet. */
  private async sendOnce(b: Batch, c: Chain): Promise<string | undefined> {
    const note = (h: string, w?: { nonce: number; maxFee: string; tip: string }) => {
      b.sent = h; b.sentAll = [...new Set([...(b.sentAll ?? (b.sent && b.sent !== h ? [b.sent] : [])), h])]; b.sentAt = Date.now(); if (w) b.sentWith = w; this.save();
    };
    // X402-notary: the count on the chain is receipts only, so notary entries never add to receipt totals
    const count = b.leaves.length - (b.notary ?? 0) - (b.shielded ?? 0) - (b.mail ?? 0); // PHALA-shield, MAIL-batch: records and mail leaves are not receipts either
    const hashes = b.sentAll ?? (b.sent ? [b.sent] : []);
    if (!hashes.length) return c.anchorRoot(b.root as Hex, count, note);
    if (typeof (c as any).txStatus !== 'function') {  // a chain without status reads (old tests): the earlier rule
      const done = await c.anchoredTx(b.root as Hex, b.sent as Hex);
      return done || c.anchorRoot(b.root as Hex, count, note);
    }
    const seen = await Promise.all(hashes.map(async (h) => [h, await c.txStatus(h as Hex)] as const));
    const won = seen.find(([, st]) => st === 'success');
    if (won) { await c.recordCost(won[0] as Hex).catch(() => {}); return won[0]; }
    if (await c.isAnchored(b.root as Hex)) return undefined; // on the chain, but the node does not show the transaction yet
    const age = Date.now() - (b.sentAt ?? 0);
    if (seen.some(([, st]) => st === 'pending')) {
      if (age < this.stuckMs) return undefined;
      // Stuck (fee too low after a gas jump): the same number with higher fees, so only one of them can land.
      if (b.sentWith) { log({ event: 'anchor_replace', chain: c.info.network }); return c.anchorRoot(b.root as Hex, count, note, b.sentWith); }
      return undefined;
    }
    // Every send was reverted, or no node knows them. A fresh send is safe once their number is used by none of them
    // (then it gets the same number) or the number has been used by another transaction.
    if (seen.every(([, st]) => st === 'unknown') && age < this.stuckMs) return undefined; // may still be on its way to the node
    return c.anchorRoot(b.root as Hex, count, note);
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
    return { v: 1, chainId: PUBLIC_NETWORKS[network], contract: ANCHOR_CHAINS[PUBLIC_NETWORKS[network]].contract, upTo, nextAt: this.dueAt(), every: this.every(),
      batches: this.batches.filter((b) => b.anchored?.network === network).map((b) => ({ leaves: b.leaves, tx: b.anchored!.txHash, ...(b.anchored!.block !== undefined ? { block: b.anchored!.block, batch: b.anchored!.batch } : {}), ...(b.own !== undefined ? { own: b.own } : {}), ...(b.notary ? { notary: b.notary } : {}), ...(b.shielded ? { shielded: b.shielded } : {}), ...(b.mail ? { mail: b.mail } : {}), ...(b.anchored!.at ? { at: b.anchored!.at } : {}) })) };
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
        // ANCHOR-1min (4): never kept on "not yet" by a cache once the batch is out; an unchanged list answers 304.
        const body = JSON.stringify(this.list(c === null ? BASE_SEPOLIA : Number(c)));
        const tag = `"${createHash('sha256').update(body).digest('base64url').slice(0, 22)}"`;
        const h = { 'cache-control': 'no-cache', etag: tag, 'access-control-allow-origin': '*', 'access-control-expose-headers': 'etag' };
        if (r.headers?.['if-none-match'] === tag) return { status: 304, headers: h };
        return { status: 200, body: new TextEncoder().encode(body), headers: { 'content-type': 'application/json', ...h } };
      },
      // MAIL-batch: the r0 mail engine hands in its leaves (book heads, proof marks); nobody else may.
      'POST /receipts/mail': async (r) => {
        const want = this.mailToken;
        if (!want || want.length < 32) return json(404, { error: 'not found' });
        const got = Buffer.from(String(r.headers?.['x-r0-mail-token'] ?? '')), w = Buffer.from(want);
        if (got.length !== w.length || !timingSafeEqual(got, w)) return json(404, { error: 'not found' });
        if (r.body.length > 200_000) return json(413, { error: 'too large' });
        let leaves: unknown;
        try { leaves = JSON.parse(new TextDecoder().decode(r.body))?.leaves; } catch { return json(400, { error: 'bad json' }); }
        if (!Array.isArray(leaves) || leaves.length > 2000) return json(400, { error: 'leaves must be a list of at most 2000' });
        try { return json(200, { added: this.addMail(leaves as string[]) }); } catch { return json(400, { error: 'bad leaf' }); }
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
