// Mailboxes for encrypted sync (see attest/src/sync.ts). The gateway stores opaque records: it never has the sync
// code or the key, only a mailbox id, the SHA-256 of the mailbox's auth secret, record slots (HMACs of names it
// does not know), ciphertexts and version numbers. Routes answer only inside OHTTP, so the gateway does not learn
// which IP address a mailbox belongs to.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { json, type Handler, type Req } from './types.ts';
import { log } from './log.ts';

export const LIMITS = { records: 5000, bytes: 25_000_000, perPush: 200, recordBytes: 1_200_000, pullBytes: 4_000_000, idleDays: 90 };
/** Review 97a: limits for the whole store, so many mailboxes cannot exhaust the gateway's disk or memory. */
export const GLOBAL = { mailboxes: 20_000, totalBytes: 2_000_000_000, minFreeBytes: 1_000_000_000, cacheBytes: 100_000_000 };
/** epoch: random per mailbox (review 97e), so a device notices that a mailbox was deleted and made again even when the
 *  new one already has more versions than its cursor; mailboxes from before have none ('legacy'). */
interface Box { authHash: string; seq: number; touched: number; epoch?: string; records: Record<string, { v: string; ver: number }> }

const ID = /^[0-9a-f]{32}$/, AUTH = /^[0-9a-f]{64}$/, KEY = /^[0-9a-f]{32}$/;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const eq = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Review 110: how long a deleted mailbox refuses pushes. */
export const ERASE_HOLD_MS = 5 * 60_000;
export class SyncStore {
  // Review 110: a deleted mailbox refuses pushes for a few minutes, so an upload that was already on its way (another
  // tab or device) cannot make it again right after a panic. Kept in memory only: a gateway restart ends the hold.
  private erased = new Map<string, number>();
  /** How long a deleted mailbox refuses pushes (tests and the demo stack may shorten it). */
  holdMs = ERASE_HOLD_MS;
  private cache = new Map<string, { b: Box; bytes: number }>();
  private cached = 0;
  /** Bytes on disk per mailbox file, and their sum (kept up to date on every write and delete). */
  private sizes = new Map<string, number>();
  private total = 0;
  constructor(private dir: string, private now = () => Date.now(), private global = GLOBAL, private freeBytes = (d: string) => { try { const s = fs.statfsSync(d); return Number(s.bavail) * Number(s.bsize); } catch { return Infinity; } }) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const f of fs.readdirSync(dir)) if (/^[0-9a-f]{32}\.json$/.test(f)) { try { this.setSize(f.slice(0, 32), fs.statSync(path.join(dir, f)).size); } catch { /* gone */ } }
  }
  private setSize(id: string, n: number | undefined) {
    this.total -= this.sizes.get(id) ?? 0;
    if (n === undefined) this.sizes.delete(id); else { this.sizes.set(id, n); this.total += n; }
  }
  /** The mailbox id of a push that falls in a delete hold, or undefined. */
  private heldId(r: { body?: Uint8Array }): string | undefined {
    if (!this.erased.size) return undefined;
    try {
      const id = JSON.parse(new TextDecoder().decode(r.body))?.id;
      const until = typeof id === 'string' ? this.erased.get(id) : undefined;
      return until !== undefined && until > this.now() ? id : undefined;
    } catch { return undefined; }
  }
  private file(id: string) { return path.join(this.dir, id + '.json'); }
  private remember(id: string, b: Box, bytes: number) {
    const old = this.cache.get(id);
    if (old) { this.cached -= old.bytes; this.cache.delete(id); }
    this.cache.set(id, { b, bytes }); this.cached += bytes;
    // Cache by bytes, not count: 200 full mailboxes would be about 5 GB of heap.
    while (this.cached > this.global.cacheBytes && this.cache.size > 1) { const [k, v] = this.cache.entries().next().value!; this.cache.delete(k); this.cached -= v.bytes; }
  }
  private forget(id: string) { const c = this.cache.get(id); if (c) { this.cached -= c.bytes; this.cache.delete(id); } }
  private load(id: string): Box | undefined {
    const c = this.cache.get(id);
    if (c) return c.b;
    try { const text = fs.readFileSync(this.file(id), 'utf8'); const b = JSON.parse(text) as Box; this.remember(id, b, text.length); return b; } catch { return undefined; }
  }
  /** Why a write of `bytes` to mailbox `id` would exceed the store's limits, or undefined. */
  private full(id: string, bytes: number): string | undefined {
    const isNew = !this.sizes.has(id);
    if (isNew && this.sizes.size >= this.global.mailboxes) return 'too many mailboxes';
    if (this.total - (this.sizes.get(id) ?? 0) + bytes > this.global.totalBytes) return 'total size';
    if (this.freeBytes(this.dir) - Math.max(0, bytes - (this.sizes.get(id) ?? 0)) < this.global.minFreeBytes) return 'disk space';
    return undefined;
  }
  private save(id: string, b: Box, text = JSON.stringify(b)) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = this.file(id) + '.tmp';
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, this.file(id));
    this.setSize(id, Buffer.byteLength(text));
    this.remember(id, b, text.length);
  }
  private size(b: Box) { let n = 0; for (const r of Object.values(b.records)) n += r.v.length; return n; }

  /** Deletes mailboxes nobody used for LIMITS.idleDays. */
  sweep(): number {
    let n = 0;
    if (!fs.existsSync(this.dir)) return 0;
    for (const f of fs.readdirSync(this.dir)) {
      if (!/^[0-9a-f]{32}\.json$/.test(f)) continue;
      const id = f.slice(0, 32), b = this.load(id);
      if (!b || this.now() - b.touched > LIMITS.idleDays * 86400_000) { fs.rmSync(this.file(id), { force: true }); this.forget(id); this.setSize(id, undefined); n++; }
    }
    return n;
  }

  routes(): Record<string, Handler> {
    const parse = (r: Req): any => { try { return JSON.parse(new TextDecoder().decode(r.body)); } catch { return undefined; } };
    const open = (r: Req, create: boolean) => {
      if (r.via !== 'ohttp') return { err: json(403, { error: 'sync works only through the relay' }) };
      const q = parse(r);
      if (!q || typeof q.id !== 'string' || !ID.test(q.id) || typeof q.auth !== 'string' || !AUTH.test(q.auth)) return { err: json(400, { error: 'bad request' }) };
      let b = this.load(q.id);
      if (!b) {
        if (!create) return { err: json(404, { error: 'no such mailbox' }) };
        b = { authHash: sha(q.auth), seq: 0, touched: this.now(), epoch: randomBytes(8).toString('hex'), records: {} };
      } else if (!eq(b.authHash, sha(q.auth))) return { err: json(403, { error: 'wrong sync code' }) };
      return { q, b };
    };
    return {
      'POST /sync/push': async (r) => {
        const held = this.heldId(r);
        if (held) return json(410, { error: 'this synced copy was just deleted; sync can start again in a few minutes' });
        const { q, b, err } = open(r, true);
        if (err) return err;
        const recs = q.records;
        if (!Array.isArray(recs) || recs.length > LIMITS.perPush) return json(400, { error: 'bad records' });
        for (const x of recs) if (!x || typeof x.k !== 'string' || !KEY.test(x.k) || typeof x.v !== 'string' || x.v.length > LIMITS.recordBytes || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(x.v)) return json(400, { error: 'bad record' });
        const next: Box = { ...b!, records: { ...b!.records } };
        for (const x of recs) next.records[x.k] = { v: x.v, ver: ++next.seq };
        if (Object.keys(next.records).length > LIMITS.records || this.size(next) > LIMITS.bytes) return json(413, { error: 'sync storage is full (25 MB, 5000 records)' });
        next.touched = this.now();
        const text = JSON.stringify(next);
        const why = this.full(q.id, Buffer.byteLength(text));
        if (why) { log({ event: 'sync_store_full', reason: why }); return json(507, { error: 'sync storage on r0 is full right now; your chats stay on this device. Try again later.' }); }
        this.save(q.id, next, text);
        log({ event: 'sync_push', count: recs.length });
        return json(200, { seq: next.seq, epoch: next.epoch ?? 'legacy' });
      },
      'POST /sync/pull': async (r) => {
        const { q, b, err } = open(r, false);
        if (err) return err;
        // U-bigsync: `keys` asks for certain slots only (pieces of one chat that came in an earlier round).
        if (q.keys !== undefined) {
          if (!Array.isArray(q.keys) || q.keys.length > LIMITS.perPush || !q.keys.every((k: unknown) => typeof k === 'string' && KEY.test(k))) return json(400, { error: 'bad keys' });
          const some: { k: string; v: string; ver: number }[] = [];
          let n = 0;
          for (const k of new Set<string>(q.keys)) {
            const x = Object.hasOwn(b!.records, k) ? b!.records[k] : undefined;
            if (!x) continue;
            if (n + x.v.length > LIMITS.pullBytes && some.length) break;
            some.push({ k, v: x.v, ver: x.ver }); n += x.v.length;
          }
          return json(200, { epoch: b!.epoch ?? 'legacy', records: some }, { 'cache-control': 'no-store' });
        }
        const since = Number.isSafeInteger(q.since) && q.since >= 0 ? q.since : 0;
        const out: { k: string; v: string; ver: number }[] = [];
        let bytes = 0, more = false;
        for (const [k, x] of Object.entries(b!.records).sort((a, c) => a[1].ver - c[1].ver)) {
          if (x.ver <= since) continue;
          if (bytes + x.v.length > LIMITS.pullBytes && out.length) { more = true; break; }
          out.push({ k, v: x.v, ver: x.ver }); bytes += x.v.length;
        }
        // Review 97g: a mailbox that is only read (a device that only pulls) must not look idle to the 90-day sweep;
        // the new time is written at most once a day.
        if (this.now() - b!.touched > 86400_000) { b!.touched = this.now(); this.save(q.id, b!); }
        // Review 97a: with more pages to come, `seq` is the version of the last record on this page, so a client that
        // moves its cursor to `seq` asks for the next page (it was the mailbox's top version, which skipped the rest).
        return json(200, { seq: more ? out[out.length - 1].ver : b!.seq, top: b!.seq, epoch: b!.epoch ?? 'legacy', records: out, more }, { 'cache-control': 'no-store' });
      },
      'POST /sync/delete': async (r) => {
        const { q, err } = open(r, false);
        if (err) return err;
        fs.rmSync(this.file(q.id), { force: true });
        this.forget(q.id); this.setSize(q.id, undefined);
        for (const [id, until] of this.erased) if (until <= this.now()) this.erased.delete(id);
        if (this.erased.size < 100_000 && this.holdMs > 0) this.erased.set(q.id, this.now() + this.holdMs);
        log({ event: 'sync_delete' });
        return json(200, { deleted: true });
      },
    };
  }
}
