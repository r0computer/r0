// S1d part 2: invite tickets for Shielded models.
//
// Shielded is invite-only. An invite code is made once by the operator (tools/shielded-invite.ts prints it once; only
// its SHA-256 is kept here). The device sends the code through the OHTTP relay with a batch of BLINDED ticket requests;
// a separate issuer key (its own origin, so a ticket is never a credit) signs them, at most `perDay` per code per UTC
// day. Every Shielded request then spends one ticket besides its credits. The ticket's nonce and signature were never
// shown to r0, so r0 cannot tell which code a message came from, or that two messages came from the same code.
//
// What r0 learns at issuance: that some holder of code X asked for N tickets at time T (no address: relay only).
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { json, type Req, type Res } from './types.ts';
import type { CreditIssuer } from './credits.ts';
import { b64url, b64urlDecode } from '../../attest/src/bytes.ts';
import { log } from './log.ts';

export const DEFAULT_TICKETS_PER_DAY = 50;
/** S1-dev: program tickets (SDK, local endpoint, r0 code) per code per UTC day, counted apart from the app's. A program
 *  message spends one per 64 KiB of request. The per-key limit of S1-dev; `programPerDay` on an invite overrides it
 *  (0: the code does not work in programs). */
export const DEFAULT_PROGRAM_TICKETS_PER_DAY = 20;
/** Demo stacks only (R0_DEMO_SHIELDED=1): the invite code browser tests type. Never valid on r0's server. */
export const DEMO_INVITE = 'r0i-DEMO-DEMO-DEMO-DEMO-DEMO-DEMO-DE';
/** Most tickets one call asks for (the app asks for 10). */
export const MAX_BATCH = 20;

export interface Invite { perDay: number; made: string; revoked?: boolean; /** S1-dev */ programPerDay?: number }
type Book = Record<string, Invite>; // sha256(code) hex -> invite

export const codeHash = (code: string) => createHash('sha256').update(normalCode(code)).digest('hex');
/** Codes are shown in groups of 4 (r0i-XXXX-XXXX-...); case, spaces and dashes do not matter when typed back. */
// NIGHT-53d: everything up to the last R0I is the prefix (spaces, quotes, 'R0_SHIELDED_INVITE=' pasted with it)
export function normalCode(code: string): string { const u = code.toUpperCase(), i = u.lastIndexOf('R0I'); return (i < 0 ? u : u.slice(i + 3)).replace(/[^A-Z2-7]/g, ''); }
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
/** A new code: 130 random bits in base32, grouped. */
export function newCode(): string {
  const b = randomBytes(17);
  let bits = 0, v = 0, out = '';
  for (const x of b) { v = (v << 8) | x; bits += 8; while (bits >= 5) { out += B32[(v >>> (bits - 5)) & 31]; bits -= 5; } v &= (1 << bits) - 1; }
  out = out.slice(0, 26);
  return 'r0i-' + out.match(/.{1,4}/g)!.join('-');
}

/** The invite list on disk (re-read when the file changes) and the per-day counts (in memory and on disk). */
export class InviteBook {
  private book: Book = {};
  private mtime = -1;
  private used: { day: string; n: Record<string, number> };
  /** Claims already answered today: the same blinded requests are signed again without counting twice (lost answer). */
  private answered = new Set<string>();
  constructor(private file: string, private now = () => Date.now()) {
    let u: any;
    try { u = JSON.parse(fs.readFileSync(this.usedFile(), 'utf8')); } catch { /* none yet */ }
    this.used = { day: typeof u?.day === 'string' ? u.day : this.today(), n: u?.n && typeof u.n === 'object' ? u.n : {} };
  }
  private usedFile() { return this.file.replace(/\.json$/, '') + '-used.json'; }
  private today() { return new Date(this.now()).toISOString().slice(0, 10); }
  private roll() { const d = this.today(); if (d !== this.used.day) { this.used = { day: d, n: {} }; this.answered.clear(); } }
  private size_ = -1;
  private load(): Book {
    try {
      // size too: two writes within one file-time tick keep the same mtime (S1-dev test found a code missing)
      const st = fs.statSync(this.file);
      if (st.mtimeMs !== this.mtime || st.size !== this.size_) { this.book = JSON.parse(fs.readFileSync(this.file, 'utf8')); this.mtime = st.mtimeMs; this.size_ = st.size; }
    } catch { this.book = {}; this.mtime = -1; this.size_ = -1; }
    return this.book;
  }
  private saveUsed() { try { fs.writeFileSync(this.usedFile() + '.tmp', JSON.stringify(this.used), { mode: 0o600 }); fs.renameSync(this.usedFile() + '.tmp', this.usedFile()); } catch { /* the in-memory count still holds */ } }

  /** Adds a code (operator tool). Returns the code; only its hash is written. */
  add(perDay = DEFAULT_TICKETS_PER_DAY): string {
    const code = newCode();
    const b = { ...this.load(), [codeHash(code)]: { perDay, made: new Date(this.now()).toISOString().slice(0, 10) } };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(b, null, 1), { mode: 0o600 }); fs.renameSync(this.file + '.tmp', this.file);
    return code;
  }
  /** Demo stacks only: a code given from outside (the browser test types it). */
  addKnown(code: string, perDay = DEFAULT_TICKETS_PER_DAY) {
    const b = this.load(); if (b[codeHash(code)]) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file + '.tmp', JSON.stringify({ ...b, [codeHash(code)]: { perDay, made: new Date(this.now()).toISOString().slice(0, 10) } }, null, 1), { mode: 0o600 }); fs.renameSync(this.file + '.tmp', this.file);
  }
  revoke(prefix: string): number {
    const b = this.load(); let n = 0;
    for (const [h, v] of Object.entries(b)) if (h.startsWith(prefix) && !v.revoked) { v.revoked = true; n++; }
    if (n) { fs.writeFileSync(this.file + '.tmp', JSON.stringify(b, null, 1), { mode: 0o600 }); fs.renameSync(this.file + '.tmp', this.file); }
    return n;
  }
  size(): number { return Object.values(this.load()).filter((v) => !v.revoked).length; }

  /** Counts `n` tickets for this code. Undefined: unknown or revoked code. Negative: over today's limit (nothing counted). */
  /** `program` (S1-dev): program tickets, counted apart, with the code's program limit. */
  take(code: string, n: number, claim: string, program = false): { left: number; again: boolean } | undefined {
    const h = codeHash(code), inv = this.load()[h];
    if (!inv || inv.revoked) return undefined;
    this.roll();
    const c = program ? h + ':p' : h, limit = program ? (Number.isSafeInteger(inv.programPerDay) && inv.programPerDay! >= 0 ? inv.programPerDay! : DEFAULT_PROGRAM_TICKETS_PER_DAY) : inv.perDay;
    const key = c + ':' + claim;
    const have = this.used.n[c] ?? 0;
    if (this.answered.has(key)) return { left: limit - have, again: true };
    if (have + n > limit) return { left: -1, again: false };
    this.used.n[c] = have + n; this.saveUsed();
    return { left: limit - have - n, again: false };
  }
  /** Gives the count back when signing failed. */
  undo(code: string, n: number, program = false) { const c = codeHash(code) + (program ? ':p' : ''); this.roll(); this.used.n[c] = Math.max(0, (this.used.n[c] ?? 0) - n); this.saveUsed(); }
  answeredOk(code: string, claim: string, program = false) { this.answered.add(codeHash(code) + (program ? ':p' : '') + ':' + claim); }
}

export interface Tickets { issuer: CreditIssuer; invites: InviteBook; /** S1-dev: the program ticket issuer while Shielded for programs is open */ program?: () => CreditIssuer | undefined }

/** POST /v1/shielded/tickets { code, requests: [blinded, ...] } through the relay. */
export async function handleTickets(r: Req, t: Tickets): Promise<Res> {
  if (r.via !== 'ohttp') return json(403, { error: 'only through the relay' });
  if (r.body.length > 64 * 1024) return json(413, { error: 'too large' });
  let b: any;
  try { b = JSON.parse(new TextDecoder().decode(r.body)); } catch { return json(400, { error: 'bad json' }); }
  const code = typeof b?.code === 'string' ? b.code.slice(0, 100) : '';
  // S1-dev: { program: true } asks for program tickets (their own key and count); refused while programs are closed
  const program = b?.program === true;
  const signer = program ? t.program?.() : t.issuer;
  if (!signer) return json(404, { error: 'Shielded models are not open to programs right now. Verified models are not affected.', program: 'closed' });
  const reqs: unknown = b?.requests;
  if (!Array.isArray(reqs) || reqs.length < 1 || reqs.length > MAX_BATCH || !reqs.every((x) => typeof x === 'string' && x.length < 1000)) return json(400, { error: 'bad request count' });
  if (normalCode(code).length < 20) return json(403, { error: 'This invite code is not known.', invite: 'unknown' });
  const claim = createHash('sha256').update(JSON.stringify(reqs)).digest('hex');
  const got = t.invites.take(code, reqs.length, claim, program);
  if (!got) { log({ event: 'shielded_tickets', reason: 'unknown' }); return json(403, { error: 'This invite code is not known or no longer valid.', invite: 'unknown' }); }
  if (got.left < 0) return json(429, { error: program ? 'This invite code has used its program tickets for today. More are given from midnight UTC.' : 'This invite code has used its tickets for today. More are given from midnight UTC.', invite: 'limit' });
  try {
    const resps = await signer.issue((reqs as string[]).map(b64urlDecode));
    t.invites.answeredOk(code, claim, program);
    log({ event: 'shielded_tickets', reason: program ? 'program' : 'ok', count: reqs.length });
    return json(200, { responses: resps.map(b64url), left: got.left });
  } catch {
    if (!got.again) t.invites.undo(code, reqs.length, program);
    return json(400, { error: 'invalid ticket request' });
  }
}
