// MAIN1: the mainnet key may spend at most a fixed amount of ETH per UTC day (owner decision i: 0.002 ETH). Every
// mainnet transaction asks here first with its estimated cost and is recorded afterwards with what it really cost
// (L2 execution + L1 data fee). A day that would go over the limit sends nothing and writes the owner a note.
import fs from 'node:fs';
import path from 'node:path';

export const MAINNET_DAILY_LIMIT_WEI = 2_000_000_000_000_000n; // 0.002 ETH
/** Under this balance the owner is asked to top the hot wallet up (owner decision i, MAIN1 step 7). */
export const MAINNET_LOW_BALANCE_WEI = 1_000_000_000_000_000n; // 0.001 ETH

interface Entry { day: string; tx: string; wei: string; what: string; at: string }
interface Ledger { v: 1; entries: Entry[]; /** reserved by sends whose cost is not known yet */ open?: { tx: string; wei: string; day: string }[] }

export const ethText = (wei: bigint) => {
  const s = wei.toString().padStart(19, '0');
  return `${s.slice(0, -18)}.${s.slice(-18, -12)}`;
};

export class SpendGuard {
  constructor(private file: string, readonly limitWei: bigint = MAINNET_DAILY_LIMIT_WEI, private now: () => number = Date.now) {}

  private read(): Ledger {
    try { const j = JSON.parse(fs.readFileSync(this.file, 'utf8')); if (j?.v === 1 && Array.isArray(j.entries)) return j; } catch { /* new ledger */ }
    return { v: 1, entries: [], open: [] };
  }
  private write(l: Ledger) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.new`;
    fs.writeFileSync(tmp, JSON.stringify(l, null, 1) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
  day(t = this.now()) { return new Date(t).toISOString().slice(0, 10); }

  /** Spent today, including sends whose final cost is not recorded yet. */
  spentToday(): bigint {
    const l = this.read(), d = this.day();
    return l.entries.filter((e) => e.day === d).reduce((a, e) => a + BigInt(e.wei), 0n)
      + (l.open ?? []).filter((o) => o.day === d).reduce((a, o) => a + BigInt(o.wei), 0n);
  }
  /** True when a transaction with this estimated cost fits into today's limit. */
  allows(estimateWei: bigint): boolean { return this.spentToday() + estimateWei <= this.limitWei; }

  /** Holds the estimate for a sent transaction until its real cost is known (a crash in between still counts it). */
  reserve(tx: string, estimateWei: bigint) {
    const l = this.read();
    l.open = [...(l.open ?? []).filter((o) => o.tx !== tx), { tx, wei: estimateWei.toString(), day: this.day() }];
    this.write(l);
  }
  /** The real cost from the transaction's receipt; replaces the reservation. Recording the same tx twice counts once. */
  record(tx: string, wei: bigint, what: string) {
    const l = this.read();
    const open = (l.open ?? []).find((o) => o.tx === tx);
    l.open = (l.open ?? []).filter((o) => o.tx !== tx);
    if (!l.entries.some((e) => e.tx === tx)) l.entries.push({ day: open?.day ?? this.day(), tx, wei: wei.toString(), what, at: new Date(this.now()).toISOString() });
    this.write(l);
  }
  /** A send that never reached the chain: frees its reservation. */
  release(tx: string) { const l = this.read(); l.open = (l.open ?? []).filter((o) => o.tx !== tx); this.write(l); }
  entries(): Entry[] { return this.read().entries; }
}

/** Real cost of a mined OP-stack transaction: execution gas plus the L1 data fee the node reports. */
export function costOf(rc: { gasUsed: bigint; effectiveGasPrice: bigint; l1Fee?: bigint | null }): bigint {
  return rc.gasUsed * rc.effectiveGasPrice + (rc.l1Fee ?? 0n);
}

/** Appends a dated note to OWNER_TODO.md once per day and topic (the hourly checks must not repeat it). */
export function ownerNote(file: string, topic: string, text: string, now = Date.now()) {
  const day = new Date(now).toISOString().slice(0, 10);
  const mark = `<!-- r0:${topic}:${day} -->`;
  let cur = '';
  try { cur = fs.readFileSync(file, 'utf8'); } catch { /* new file */ }
  if (cur.includes(mark)) return false;
  fs.appendFileSync(file, `\n${mark}\n### ${day}: ${text}\n`);
  return true;
}
