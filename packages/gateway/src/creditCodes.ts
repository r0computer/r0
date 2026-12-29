// U-codes (owner decision j): credit codes. The owner makes a code on the server (tools/make-code.sh); only its
// SHA-256 is kept. A device or program sends the code through the OHTTP relay together with BLINDED token requests and
// gets ordinary Verified credits back, signed by the normal credit key. r0 never sees the credits it signed, so it
// cannot tell which answers were paid with a code, or link two answers to the same code.
//
// What r0 learns: that some holder of code X claimed N credits at time T (no address: relay only).
// Guessing: codes carry 130 random bits; wrong codes are also limited for everyone together (the relay hides who asks).
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { json, type Req, type Res } from './types.ts';
import type { CreditIssuer } from './credits.ts';
import { b64url, b64urlDecode } from '../../attest/src/bytes.ts';
import { log } from './log.ts';
import { RateLimiter } from './ratelimit.ts';

export const MAX_PER_USE = 1000;
export const OPEN_LIMIT = 20_000;
export const DEFAULT_DAYS = 30;
/** Wrong codes per minute, over all callers together. */
export const WRONG_PER_MIN = 30;

export interface CreditCode { credits: number; uses: number; used: number; expires: string; made: string; note?: string; revoked?: boolean }
type Book = Record<string, CreditCode>; // sha256(normal code) hex -> code

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
/** Case, spaces and dashes do not matter when typed back; the r0c- prefix is optional. */
// NIGHT-53d: same normal form as attest normalCreditCode (everything up to the last R0C is the prefix: quotes, 'R0_CODE=')
export function normalCode(code: string): string { const u = code.toUpperCase(), i = u.lastIndexOf('R0C'); return (i < 0 ? u : u.slice(i + 3)).replace(/[^A-Z2-7]/g, ''); }
export const codeHash = (code: string) => createHash('sha256').update('r0 credit code\n' + normalCode(code)).digest('hex');
/** 26 base32 characters = 130 random bits, shown in groups of 4. */
export function newCode(): string {
  const b = randomBytes(17);
  let bits = 0, v = 0, out = '';
  for (const x of b) { v = (v << 8) | x; bits += 8; while (bits >= 5) { out += B32[(v >>> (bits - 5)) & 31]; bits -= 5; } v &= (1 << bits) - 1; }
  return 'r0c-' + out.slice(0, 26).match(/.{1,4}/g)!.join('-');
}

export class CodeBook {
  private book: Book = {};
  private mtime = -1;
  /** Claims already answered: the same blinded requests are signed again without using the code twice (lost answer). */
  private answered = new Set<string>();
  constructor(private file: string, private now = () => Date.now()) {}
  private load(): Book {
    try {
      const st = fs.statSync(this.file);
      if (st.mtimeMs !== this.mtime) { this.book = JSON.parse(fs.readFileSync(this.file, 'utf8')); this.mtime = st.mtimeMs; }
    } catch { this.book = {}; this.mtime = -1; }
    return this.book;
  }
  private save(b: Book) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(b, null, 1), { mode: 0o600 }); fs.renameSync(this.file + '.tmp', this.file);
    this.mtime = fs.statSync(this.file).mtimeMs; this.book = b;
  }
  private open(c: CreditCode) { return !c.revoked && c.used < c.uses && Date.parse(c.expires) > this.now(); }
  /** Credits still claimable over all open codes. */
  openCredits(): number { return Object.values(this.load()).filter((c) => this.open(c)).reduce((n, c) => n + c.credits * (c.uses - c.used), 0); }

  /** Operator tool. Returns the code once; only its hash is written. */
  add(o: { credits: number; uses?: number; days?: number; note?: string; force?: boolean }): string {
    const uses = o.uses ?? 1, days = o.days ?? DEFAULT_DAYS;
    if (!Number.isSafeInteger(o.credits) || o.credits < 1 || o.credits > MAX_PER_USE) throw new Error(`credits per use must be 1 to ${MAX_PER_USE}`);
    if (!Number.isSafeInteger(uses) || uses < 1 || uses > 10_000) throw new Error('uses must be 1 to 10000');
    if (!Number.isSafeInteger(days) || days < 1 || days > 366) throw new Error('days must be 1 to 366');
    const after = this.openCredits() + o.credits * uses;
    if (after > OPEN_LIMIT && !o.force) throw new Error(`all open codes together would hold ${after} credits (limit ${OPEN_LIMIT}); add --force to make it anyway`);
    const code = newCode();
    const made = new Date(this.now());
    this.save({ ...this.load(), [codeHash(code)]: { credits: o.credits, uses, used: 0, expires: new Date(made.getTime() + days * 86400_000).toISOString(), made: made.toISOString(), ...(o.note ? { note: o.note.replace(/[\u0000-\u001f]/g, ' ').slice(0, 120) } : {}) } });
    return code;
  }
  list(): (CreditCode & { id: string })[] { return Object.entries(this.load()).map(([h, c]) => ({ id: h.slice(0, 12), ...c })); }
  revoke(prefix: string): number {
    if (!/^[0-9a-f]{6,64}$/.test(prefix)) return 0;
    const b = this.load(); let n = 0;
    for (const [h, c] of Object.entries(b)) if (h.startsWith(prefix) && !c.revoked) { c.revoked = true; n++; }
    if (n) this.save(b);
    return n;
  }

  /** Uses the code once for `n` blinded requests. Synchronous, so parallel claims cannot use one code twice. */
  take(code: string, n: number, claim: string): { ok: true; again: boolean; left: number } | { ok: false; why: 'unknown' | 'used' | 'expired' | 'count'; credits?: number } {
    const h = codeHash(code), b = this.load(), c = b[h];
    if (!c || c.revoked) return { ok: false, why: 'unknown' };
    if (this.answered.has(h + ':' + claim)) return { ok: true, again: true, left: c.uses - c.used };
    if (Date.parse(c.expires) <= this.now()) return { ok: false, why: 'expired' };
    if (c.used >= c.uses) return { ok: false, why: 'used' };
    if (n !== c.credits) return { ok: false, why: 'count', credits: c.credits };
    c.used++;
    this.save(b);
    return { ok: true, again: false, left: c.uses - c.used };
  }
  undo(code: string) { const b = this.load(), c = b[codeHash(code)]; if (c && c.used > 0) { c.used--; this.save(b); } }
  answeredOk(code: string, claim: string) { this.answered.add(codeHash(code) + ':' + claim); }
}

const WRONG = 'This code is not known or no longer valid.';
/** POST /credits/code { code, requests: [blinded, ...] }, through the relay only. */
export function codeRoute(book: CodeBook, issuer: CreditIssuer, wrong = new RateLimiter(WRONG_PER_MIN, 60_000)) {
  return async (r: Req): Promise<Res> => {
    if (r.via !== 'ohttp') return json(403, { error: 'only through the relay' });
    if (r.body.length > 600_000) return json(413, { error: 'too large' });
    let b: any;
    try { b = JSON.parse(new TextDecoder().decode(r.body)); } catch { return json(400, { error: 'bad json' }); }
    const code = typeof b?.code === 'string' ? b.code.slice(0, 100) : '';
    const reqs: unknown = b?.requests;
    if (!Array.isArray(reqs) || reqs.length < 1 || reqs.length > MAX_PER_USE || !reqs.every((x) => typeof x === 'string' && x.length < 1000)) return json(400, { error: 'bad request count' });
    if (wrong.remaining('all') <= 0) return json(429, { error: 'Too many wrong codes were tried just now. Try again in a minute.', code: 'busy' }, { 'retry-after': '60' });
    const claim = createHash('sha256').update(JSON.stringify(reqs)).digest('hex');
    const got = normalCode(code).length === 26 ? book.take(code, reqs.length, claim) : { ok: false as const, why: 'unknown' as const };
    if (!got.ok) {
      if (got.why === 'unknown') { wrong.hit('all'); log({ event: 'credit_code', reason: 'unknown' }); return json(403, { error: WRONG, code: 'unknown' }); }
      if (got.why === 'count') return json(400, { error: `This code gives ${got.credits} credits: send that many requests.`, code: 'count', credits: got.credits });
      return json(410, { error: got.why === 'used' ? 'This code was already used.' : 'This code has expired.', code: got.why });
    }
    try {
      const resps = await issuer.issue((reqs as string[]).map(b64urlDecode));
      book.answeredOk(code, claim);
      log({ event: 'credit_code', reason: 'ok', count: reqs.length });
      return json(200, { responses: resps.map(b64url), left: got.left });
    } catch {
      if (!got.again) book.undo(code);
      return json(400, { error: 'invalid token request' });
    }
  };
}
