// U-count: the receipt totals on proof.r0.computer show r0's own test requests apart from all others.
// Own tests are counted by the operator grant only (the local minting tool, which this file does not import), never by IP or anything about a visitor:
// 1. mintTokens writes the id (sha256 of the nonce) of every token it mints to OPERATOR_TOKENS_FILE in the data
//    directory. The id is what the gateway already keeps for every spent token, so this adds nothing about visitors.
// 2. A chat paid only with such tokens notes sha256 of its encrypted body (in memory, a few hours). That hash is the
//    receipt's requestHash, so nothing new is linked: r0 relays the same ciphertext either way.
// 3. POST /receipts counts a receipt as an own test when its requestHash was noted. The count can only be too low
//    (a gateway restart between answer and receipt, or a receipt sent hours later, counts as "other"), never too high:
//    a visitor cannot get a hash noted without spending operator tokens.
import fs from 'node:fs';
import { createHash } from 'node:crypto';

export const OPERATOR_TOKENS_FILE = 'operator-tokens.txt';
/** Token ids older than this are dropped from the file when it is next written (tokens are spent within minutes). */
export const OPERATOR_TOKENS_DAYS = 3;

const day = (now: number) => new Date(now).toISOString().slice(0, 10);

/** Appends minted token ids ("YYYY-MM-DD id" per line), dropping lines older than OPERATOR_TOKENS_DAYS. */
export function recordOperatorTokens(file: string, ids: string[], now = Date.now()): void {
  const cut = day(now - OPERATOR_TOKENS_DAYS * 86_400_000);
  let old: string[] = [];
  try { old = fs.readFileSync(file, 'utf8').split('\n').filter((l) => /^\d{4}-\d\d-\d\d [0-9a-f]{64}$/.test(l) && l.slice(0, 10) >= cut); } catch { /* none yet */ }
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, [...old, ...ids.map((id) => `${day(now)} ${id}`)].join('\n') + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export class OwnTests {
  private ids = new Set<string>();
  private stamp = '';
  private requests = new Map<string, number>(); // sha256(encrypted body) -> time noted (insertion order = age)
  constructor(private file: string, private ttlMs = 6 * 3600_000, private max = 20_000, private now: () => number = Date.now) {}

  /** Re-reads the operator token file when it changed (mtime + size). */
  private load() {
    let st: fs.Stats;
    try { st = fs.statSync(this.file); } catch { this.ids.clear(); this.stamp = ''; return; }
    const stamp = `${st.mtimeMs}:${st.size}`;
    if (stamp === this.stamp) return;
    this.stamp = stamp;
    this.ids = new Set(fs.readFileSync(this.file, 'utf8').split('\n').map((l) => l.slice(11)).filter((id) => /^[0-9a-f]{64}$/.test(id)));
  }

  /** True when every spent token id came from the operator grant. */
  isOperator(ids: string[]): boolean {
    if (!ids.length) return false;
    this.load();
    return ids.every((id) => this.ids.has(id));
  }

  /** Notes a request paid with operator tokens by the hash its receipt will carry. */
  noteRequest(body: Uint8Array): void {
    this.prune();
    const h = createHash('sha256').update(body).digest('hex');
    this.requests.delete(h);
    this.requests.set(h, this.now());
    while (this.requests.size > this.max) this.requests.delete(this.requests.keys().next().value!);
  }

  isOwn(requestHash: string): boolean {
    if (!/^[0-9a-f]{64}$/.test(requestHash)) return false;
    this.prune();
    return this.requests.has(requestHash);
  }

  private prune() {
    const cut = this.now() - this.ttlMs;
    for (const [h, at] of this.requests) { if (at >= cut) break; this.requests.delete(h); }
  }
}
