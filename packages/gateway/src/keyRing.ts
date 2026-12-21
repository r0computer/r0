// Rotating Oblivious HTTP keys. Every period (default 1 day since item 88; was 7 days) the gateway makes a fresh random
// key pair (X-Wing hybrid post-quantum + classic X25519) and offers only that pair in /config. The previous pair is
// still accepted for a grace period (default 1 hour; was 1 day) so open tabs keep working; after that its private seed is deleted from disk and
// memory. Someone who steals the gateway's secrets later cannot decrypt relay traffic captured before the last
// period + grace. Each new key is written to the public key log before it is offered.
import fs from 'node:fs';
import { generateServerKey, generateXWingServerKey, type ServerKey } from '../../attest/src/ohttp.ts';
import { extract, expand } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { enc, hexToBytes, bytesToHex } from '../../attest/src/bytes.ts';
import { log } from './log.ts';

export const DEFAULT_PERIOD_MS = 24 * 3600_000, DEFAULT_GRACE_MS = 3600_000;
const ZERO_DELAY_MS = 30_000;
/** Review 97g: rotation settings from the environment. A value that is not a whole number of milliseconds in range
 *  (period 10 s to 24 h, grace 0 to 1 h, so no key lives past the 25 hours clients accept) falls back to the default. */
export function rotationFromEnv(env: Record<string, string | undefined>, warn: (m: string) => void = () => {}): { periodMs: number; graceMs: number } {
  const pick = (name: string, def: number, min: number, max: number) => {
    const raw = env[name];
    if (raw === undefined || raw === '') return def;
    const n = Number(raw);
    if (Number.isSafeInteger(n) && n >= min && n <= max) return n;
    warn(`${name}=${raw} is not a whole number from ${min} to ${max}; using ${def}`);
    return def;
  };
  return { periodMs: pick('R0_OHTTP_ROTATE_MS', DEFAULT_PERIOD_MS, 10_000, DEFAULT_PERIOD_MS), graceMs: pick('R0_OHTTP_GRACE_MS', DEFAULT_GRACE_MS, 0, DEFAULT_GRACE_MS) };
}

export type Kem = 'xwing' | 'x25519';
interface Stored { id: number; kem: Kem; seed: string; createdAt: string; currentUntil: string; acceptUntil: string; legacy?: boolean }
export interface KeyInfo { id: number; kem: Kem; notBefore: string; currentUntil: string; expires: string }
interface Live { s: Stored; key: ServerKey }

const FIRST_ID = 16, LAST_ID = 255;
const iso = (ms: number) => new Date(ms).toISOString();

export interface KeyRingOptions {
  periodMs?: number;
  graceMs?: number;
  now?: () => number;
  /** Called for every new key before it is offered (the public key log). */
  onNew?: (k: ServerKey, info: KeyInfo) => void;
  /** Seed file of the keys used before rotation existed (ids 1 and 2); accepted for one grace period, then deleted. */
  legacySeedFile?: string;
}

async function build(s: Stored): Promise<ServerKey> {
  const seed = hexToBytes(s.seed);
  return s.kem === 'xwing' ? generateXWingServerKey(s.id, seed) : generateServerKey(s.id, seed);
}

export class KeyRing {
  private live: Live[] = [];
  private nextId = FIRST_ID;
  private readonly period: number;
  private readonly grace: number;
  private readonly now: () => number;
  private chain: Promise<void> = Promise.resolve();
  private capped = false;

  private constructor(private file: string, private o: KeyRingOptions) {
    this.period = o.periodMs ?? DEFAULT_PERIOD_MS;
    this.grace = o.graceMs ?? DEFAULT_GRACE_MS;
    this.now = o.now ?? Date.now;
  }

  static async open(file: string, o: KeyRingOptions = {}): Promise<KeyRing> {
    const r = new KeyRing(file, o);
    let stored: Stored[] = [];
    let nextId = FIRST_ID;
    try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); stored = d.keys ?? []; nextId = d.nextId ?? FIRST_ID; } catch { /* first start */ }
    r.nextId = nextId;
    if (!stored.length && o.legacySeedFile && fs.existsSync(o.legacySeedFile)) {
      // Keys from before rotation: accepted for one grace period (no longer offered), then the seed file is deleted.
      const seed = hexToBytes(fs.readFileSync(o.legacySeedFile, 'utf8').trim());
      const pq = expand(sha256, extract(sha256, seed, enc.encode('r0 gateway ohttp')), enc.encode('x-wing key v1'), 32);
      const t = r.now();
      const base = { createdAt: iso(t), currentUntil: iso(t), acceptUntil: iso(t + r.grace), legacy: true };
      stored = [{ id: 2, kem: 'xwing', seed: bytesToHex(pq), ...base }, { id: 1, kem: 'x25519', seed: bytesToHex(seed), ...base }];
    }
    // A shorter period or grace (item 88) applies to keys made under a longer one too: their lifetimes are capped, so
    // the current pair is replaced at once if it is already older than the new period. Keys only ever get shorter.
    for (const s of stored) {
      if (s.legacy) continue;
      const cur = Math.min(Date.parse(s.currentUntil), Date.parse(s.createdAt) + r.period);
      const acc = Math.min(Date.parse(s.acceptUntil), cur + r.grace);
      if (cur !== Date.parse(s.currentUntil) || acc !== Date.parse(s.acceptUntil)) { s.currentUntil = iso(cur); s.acceptUntil = iso(acc); r.capped = true; }
    }
    for (const s of stored) r.live.push({ s, key: await build(s) });
    await r.rotate();
    if (r.capped) { r.save(); log({ event: 'ohttp_key_lifetimes_capped' }); }
    return r;
  }

  private save() {
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, nextId: this.nextId, keys: this.live.map((l) => l.s) }, null, 1) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  private dirty = false;

  private takeId(): number {
    const used = new Set(this.live.map((l) => l.s.id));
    for (let i = 0; i <= LAST_ID - FIRST_ID; i++) {
      const id = this.nextId;
      this.nextId = id >= LAST_ID ? FIRST_ID : id + 1;
      if (!used.has(id)) return id;
    }
    throw new Error('no free OHTTP key id');
  }

  /** Drops expired keys (deleting their seeds) and makes a new pair when the current one is due. Serialized. */
  rotate(): Promise<void> {
    this.chain = this.chain.then(() => this.rotateNow()).catch((e) => { log({ event: 'ohttp_rotate_error', reason: String(e?.message ?? e).slice(0, 80) }); });
    return this.chain;
  }

  private async rotateNow() {
    const t = this.now();
    const before = this.live.length;
    const expired = this.live.filter((l) => Date.parse(l.s.acceptUntil) <= t);
    this.live = this.live.filter((l) => !expired.includes(l));
    // Review 97g: the seed goes at once (it is what is saved); the key in memory is zeroed a little later, so a request
    // that found this key just before it expired can finish opening its message instead of failing on a zeroed key.
    for (const l of expired) { l.s.seed = ''; const sk = l.key.secretKey; if (sk) setTimeout(() => sk.fill(0), ZERO_DELAY_MS).unref?.(); }
    let changed = this.live.length !== before;
    for (const kem of ['xwing', 'x25519'] as Kem[]) {
      if (this.live.some((l) => l.s.kem === kem && Date.parse(l.s.createdAt) <= t && t < Date.parse(l.s.currentUntil))) continue;
      const s: Stored = { id: this.takeId(), kem, seed: bytesToHex(crypto.getRandomValues(new Uint8Array(32))), createdAt: iso(t), currentUntil: iso(t + this.period), acceptUntil: iso(t + this.period + this.grace) };
      const key = await build(s);
      this.o.onNew?.(key, this.infoOf(s));
      this.live.push({ s, key });
      changed = true;
      log({ event: 'ohttp_key_new', reason: kem, count: s.id });
    }
    // Review 97a: a failed save (disk full) is retried on every tick, so deleted seeds never stay on disk until the
    // next rotation (they would outlive the documented 25 hours by up to a day).
    if (changed || this.dirty) { this.dirty = true; this.save(); this.dirty = false; }
    if (expired.some((l) => l.s.legacy) && this.o.legacySeedFile && !this.live.some((l) => l.s.legacy)) {
      fs.rmSync(this.o.legacySeedFile, { force: true });
      log({ event: 'ohttp_legacy_key_deleted' });
    }
  }

  private infoOf(s: Stored): KeyInfo { return { id: s.id, kem: s.kem, notBefore: s.createdAt, currentUntil: s.currentUntil, expires: s.acceptUntil }; }

  /** The pair offered to clients now, X-Wing first. */
  current(): ServerKey[] {
    const t = this.now();
    const pick = (kem: Kem) => this.live.filter((l) => l.s.kem === kem && Date.parse(l.s.createdAt) <= t && t < Date.parse(l.s.currentUntil)).sort((a, b) => Date.parse(b.s.createdAt) - Date.parse(a.s.createdAt))[0];
    return [pick('xwing'), pick('x25519')].filter(Boolean).map((l) => l!.key);
  }
  /** Every key that still decrypts (current + grace). */
  accepted(): ServerKey[] { const t = this.now(); return this.live.filter((l) => t < Date.parse(l.s.acceptUntil)).map((l) => l.key); }
  /** Public metadata of the offered keys (ids, validity), for /config. */
  info(): KeyInfo[] { const cur = new Set(this.current()); return this.live.filter((l) => cur.has(l.key)).map((l) => this.infoOf(l.s)); }
  all(): KeyInfo[] { return this.live.map((l) => this.infoOf(l.s)); }
}
