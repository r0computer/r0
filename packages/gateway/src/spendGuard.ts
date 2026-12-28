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

  /** Only a missing file is a new ledger. A ledger that cannot be read or has an unknown shape stops every send
   *  (fail closed): reading it as "nothing spent" would reset the day's count and the next write would erase it. */
  private read(): Ledger {
    let raw: string;
    try { raw = fs.readFileSync(this.file, 'utf8'); } catch (e: any) {
      if (e?.code === 'ENOENT') return { v: 1, entries: [], open: [] };
      throw new Error(`mainnet spend ledger unreadable (${e?.code ?? 'error'}); nothing is sent`);
    }
    let j: any;
    try { j = JSON.parse(raw); } catch { throw new Error('mainnet spend ledger is not valid JSON; nothing is sent'); }
    const wei = (x: any) => typeof x?.wei === 'string' && /^\d{1,40}$/.test(x.wei) && typeof x?.day === 'string';
    if (j?.v !== 1 || !Array.isArray(j.entries) || !j.entries.every(wei) || (j.open !== undefined && (!Array.isArray(j.open) || !j.open.every(wei))))
      throw new Error('mainnet spend ledger has an unknown shape; nothing is sent');
    return j;
  }
  private write(l: Ledger) {
    // Reservations older than a week can no longer count for any day the guard asks about; drop them.
    const cut = this.day(this.now() - 7 * 86_400_000);
    l.open = (l.open ?? []).filter((o) => o.day >= cut);
    l.entries = compactEntries(l.entries, this.day(this.now() - KEEP_DAYS * 86_400_000));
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
  /** True when a transaction with this estimated cost fits into today's limit. False when the ledger cannot be read. */
  allows(estimateWei: bigint): boolean { try { return this.spentToday() + estimateWei <= this.limitWei; } catch { return false; } }

  /** Holds the estimate for a signed transaction before it is broadcast, until its real cost is known (a crash in
   *  between still counts it). */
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
  /** ANCHOR-1min (6): what the last 7 full UTC days cost on average per day (0 without history). */
  dailyUse(): bigint {
    const today = this.day(), from = this.day(this.now() - 7 * 86_400_000);
    return this.read().entries.filter((e) => e.day >= from && e.day < today).reduce((a, e) => a + BigInt(e.wei), 0n) / 7n;
  }
}

/** ANCHOR-1min (3): with a transaction a minute the ledger would grow without end. Days older than KEEP_DAYS become
 *  one entry each with the day's total (the daily limit only ever asks about today). */
export const KEEP_DAYS = 14;
export function compactEntries(entries: Entry[], before: string): Entry[] {
  const old = new Map<string, { wei: bigint; n: number; at: string }>();
  const keep: Entry[] = [];
  for (const e of entries) {
    if (e.day >= before) { keep.push(e); continue; }
    const m = /^(\d+) transactions$/.exec(e.what);
    const o = old.get(e.day) ?? { wei: 0n, n: 0, at: e.at };
    o.wei += BigInt(e.wei); o.n += e.tx.startsWith('total:') && m ? Number(m[1]) : 1;
    old.set(e.day, o);
  }
  const totals = [...old].sort(([a], [b]) => a.localeCompare(b)).map(([day, o]) => ({ day, tx: `total:${day}`, wei: o.wei.toString(), what: `${o.n} transactions`, at: o.at }));
  return [...totals, ...keep];
}

/** ANCHOR-1min (6): the hot wallet needs topping up when it holds less than 14 days at the last 7 days' use, or under
 *  the fixed floor. */
export function lowBalance(balanceWei: bigint, dailyUseWei: bigint): boolean {
  return balanceWei < MAINNET_LOW_BALANCE_WEI || balanceWei < dailyUseWei * 14n;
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
