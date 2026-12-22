// r0's public key log: an append-only Merkle log of every key and app build r0 serves (OHTTP key configs, the credit
// issuer key, receipt signing keys, deployed web-app build roots). Clients check that what they use is in the log and
// that the log only grew since they last looked, so r0 cannot quietly give one person a different key or build.
// Heads are signed with the receipt key (EIP-191). Once the testnet key is funded, roots are anchored onchain too.
import fs from 'node:fs';
import { entryLeaf, rootOf, inclusionProof, consistencyProof, headMessage, bytesToHex, type KeyLogEntry, type KeyLogHead, type KeyLogKind } from '../../attest/src/tlog.ts';
import { json, type Handler } from './types.ts';
import { validCosig, validStdCosig, viewCosig, TRUSTED_WITNESSES, type Cosignature, type StdCosignature } from '../../attest/src/witness.ts';
import type { Chain } from './chain.ts';
import { log } from './log.ts';
import { keyLogFeed } from './keyLogFeed.ts';
import { checkpointText, signNote } from '../../attest/src/note.ts';

const MAX_ENTRIES_PER_PAGE = 1000;
const MAX_WITNESSES = 100;

export class KeyLog {
  /** Address of the app, for links in the feed. */
  publicBase = 'https://app.r0.computer';
  private entries: KeyLogEntry[] = [];
  private anchored: string[] = [];
  private cosigs: (Cosignature | StdCosignature)[] = [];   // latest cosignature per witness key (r0's format or standard)
  private kept = new Set([...TRUSTED_WITNESSES.map((w) => w.vkey ?? w.publicKey), ...(process.env.R0_WITNESS_KEYS ?? '').split(',').filter((k) => /^[0-9a-f]{64}$/.test(k) || k.includes('+'))]);
  private headCache?: KeyLogHead;
  private cpCache?: { size: number; note: string };
  /** Standard checkpoint signing (item 67): origin = key name, Ed25519 secret. Set by the server. */
  checkpointSigner?: { origin: string; secret: Uint8Array };
  constructor(private file: string, private signer: { address: string; sign: (message: string) => Promise<string> }, private now: () => number = Date.now, keepWitnesses: string[] = []) {
    for (const k of keepWitnesses) this.kept.add(k);
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(d.entries)) this.entries = d.entries;
      if (Array.isArray(d.anchored)) this.anchored = d.anchored;
      if (Array.isArray(d.cosigs)) this.cosigs = d.cosigs.filter((c: unknown) => validCosig(c) || validStdCosig(c));
    } catch { /* new log */ }
  }
  get size() { return this.entries.length; }
  list() { return this.entries.slice(); }

  /** Appends the value unless the same kind+value is already logged. Never rewrites or removes an entry. Blocks and
   *  unblocks toggle: a block can be logged again when the latest entry for that value is its unblock, and back. */
  add(kind: KeyLogKind, value: string, note?: string): boolean {
    if (!value) return false;
    if (kind === 'engine-block' || kind === 'engine-unblock') {
      let last: KeyLogEntry | undefined;
      for (const e of this.entries) if ((e.kind === 'engine-block' || e.kind === 'engine-unblock') && e.value === value) last = e;
      if (last ? last.kind === kind : kind === 'engine-unblock') return false;
    } else if (this.entries.some((e) => e.kind === kind && e.value === value)) return false;
    const e: KeyLogEntry = { v: 1, kind, value, at: new Date(this.now()).toISOString().slice(0, 19) + 'Z', ...(note ? { note: note.slice(0, 120) } : {}) };
    this.entries.push(e);
    this.headCache = undefined;
    this.save();
    log({ event: 'keylog_add', reason: kind, count: this.entries.length });
    return true;
  }

  private save() {
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ entries: this.entries, anchored: this.anchored, cosigs: this.cosigs }, null, 1) + '\n', { mode: 0o644 });
    fs.renameSync(tmp, this.file);
  }

  private leaves() { return this.entries.map(entryLeaf); }

  /** Stores a witness cosignature if it is well formed, correctly signed, recent, and matches this log at that size.
   *  Keeps one (the newest) per witness key, at most MAX_WITNESSES keys. */
  addCosig(x: unknown): string | undefined {
    if (!validCosig(x) && !(validStdCosig(x) && this.checkpointSigner)) return 'malformed cosignature';
    if (!viewCosig(x, this.checkpointSigner?.origin)) return 'bad signature';
    const nowS = Math.floor(this.now() / 1000);
    if (x.time < nowS - 600 || x.time > nowS + 300) return 'time too far from now';
    if (x.size > this.entries.length || bytesToHex(rootOf(this.leaves().slice(0, x.size))) !== x.root) return 'not a head of this log';
    const id = (c: Cosignature | StdCosignature) => (c.v === 2 ? c.vkey : c.publicKey);
    const prev = this.cosigs.find((c) => id(c) === id(x));
    if (prev && (prev.time >= x.time || prev.size > x.size)) return 'older than the stored cosignature';
    // Witnesses pinned in the app (and R0_WITNESS_KEYS) are always kept; anyone else shares MAX_WITNESSES slots, so a
    // flood of throwaway witness keys cannot push out the cosignatures clients actually check.
    const all = [...this.cosigs.filter((c) => id(c) !== id(x)), x].sort((a, b) => b.time - a.time);
    this.cosigs = [...all.filter((c) => this.kept.has(id(c))), ...all.filter((c) => !this.kept.has(id(c))).slice(0, MAX_WITNESSES)];
    this.save();
    log({ event: 'keylog_cosign', reason: (x.v === 2 ? x.vkey.split('+')[0] : x.witness).slice(0, 32), count: x.size });
    return undefined;
  }
  cosignatures() { return this.cosigs.slice(); }
  /** Consistency proof from `old` entries to the current tree (RFC 6962), empty for 0 or the current size. */
  consistencyFrom(old: number): Uint8Array[] {
    return old <= 0 || old >= this.entries.length ? [] : consistencyProof(old, this.leaves());
  }

  async head(): Promise<KeyLogHead> {
    if (this.headCache) return this.headCache;
    const size = this.entries.length;
    const root = bytesToHex(rootOf(this.leaves()));
    const at = new Date(this.now()).toISOString().slice(0, 19) + 'Z';
    const signature = await this.signer.sign(headMessage({ size, root, at }));
    this.headCache = { v: 1, log: 'r0-key-log', size, root, at, signer: this.signer.address, signature };
    return this.headCache;
  }

  /** The current tree as a standard checkpoint note (C2SP tlog-checkpoint, signed-note Ed25519), or undefined. */
  checkpoint(): string | undefined {
    const c = this.checkpointSigner;
    if (!c) return undefined;
    if (this.cpCache?.size === this.entries.length) return this.cpCache.note;
    const note = signNote(checkpointText(c.origin, this.entries.length, rootOf(this.leaves())), c.origin, c.secret);
    this.cpCache = { size: this.entries.length, note };
    return note;
  }

  /** X1: the same contract holds receipt batches, so a key log head is stored with 0 receipts: whoever adds up the
   *  receipts on the chain must not count log entries. (The first head, before 2026-12-21, carried the log size.)
   *  Anchors the current root onchain when the chain is writable and this root is not anchored yet. */
  async anchor(chain: Chain): Promise<void> {
    if (!chain.writable || !this.entries.length) return;
    const root = bytesToHex(rootOf(this.leaves()));
    if (this.anchored.includes(`${chain.info.network}:${root}`)) return;
    try {
      // A restart between the broadcast and the save below must not send the same root again: the contract refuses
      // it, and the log would retry (and fail) every round until a new entry changes the root.
      if (await chain.isAnchored(('0x' + root) as `0x${string}`)) {
        this.anchored.push(`${chain.info.network}:${root}`);
        this.save();
        return;
      }
      const tx = await chain.anchorRoot(('0x' + root) as `0x${string}`, 0);
      this.anchored.push(`${chain.info.network}:${root}`);
      this.save();
      log({ event: 'keylog_anchor', tx, chain: chain.info.network, count: this.entries.length });
    } catch (e: any) { log({ event: 'keylog_anchor_error', reason: String(e?.shortMessage ?? e?.message ?? e).slice(0, 80) }); }
  }

  routes(): Record<string, Handler> {
    const int = (v: string | null) => (v !== null && /^\d{1,9}$/.test(v) ? Number(v) : NaN);
    return {
      'GET /keylog/head': async () => json(200, await this.head(), { 'cache-control': 'no-store' }),
      'GET /keylog/feed.xml': async () => ({ status: 200, headers: { 'content-type': 'application/atom+xml; charset=utf-8', 'cache-control': 'max-age=300' },
        body: new TextEncoder().encode(keyLogFeed(this.entries, await this.head(), { base: this.publicBase })) }),
      'GET /keylog/entries': async (r) => {
        const start = int(r.query.get('start') ?? '0');
        const end = Math.min(int(r.query.get('end') ?? String(this.size)), this.size, start + MAX_ENTRIES_PER_PAGE);
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end) return json(400, { error: 'bad range' });
        return json(200, { start, entries: this.entries.slice(start, end) }, { 'cache-control': 'no-store' });
      },
      'GET /keylog/proof': async (r) => {
        const index = int(r.query.get('index')), size = int(r.query.get('size'));
        if (!(index >= 0 && size > index && size <= this.size)) return json(400, { error: 'bad index or size' });
        return json(200, { index, size, proof: inclusionProof(index, this.leaves().slice(0, size)).map(bytesToHex) });
      },
      'GET /keylog/checkpoint': async () => {
        const n = this.checkpoint();
        return n ? { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }, body: new TextEncoder().encode(n) } : json(404, { error: 'no checkpoint key' });
      },
      'GET /keylog/cosignatures': async () => json(200, { cosignatures: this.cosigs }, { 'cache-control': 'no-store' }),
      'POST /keylog/cosign': async (r) => {
        if (r.body.length > 2000) return json(413, { error: 'too large' });
        let x: unknown;
        try { x = JSON.parse(new TextDecoder().decode(r.body)); } catch { return json(400, { error: 'bad json' }); }
        const err = this.addCosig(x);
        return err ? json(400, { error: err }) : json(200, { ok: true });
      },
      'GET /keylog/consistency': async (r) => {
        const first = int(r.query.get('first')), second = int(r.query.get('second'));
        if (!(first >= 1 && second >= first && second <= this.size)) return json(400, { error: 'bad sizes' });
        return json(200, { first, second, proof: consistencyProof(first, this.leaves().slice(0, second)).map(bytesToHex) });
      },
    };
  }
}
