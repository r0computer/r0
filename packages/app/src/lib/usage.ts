// Local usage history: what credits came in and went out, kept only in the encrypted vault on this device.
// r0's server cannot keep such a list: credits are unlinkable blind tokens, so it never knows whose they are.
export type UsageKind = 'spend' | 'refund' | 'free' | 'buy' | 'code';
export interface UsageEntry { at: string; kind: UsageKind; credits: number; model?: string; /** only the web search of a message was refunded: the answer still counts */ search?: true; /** MAIN2-c: credits bought with real USDC on Base */ net?: 'base' }

export const USAGE_KEY = 'usage';
export const MAX_ENTRIES = 2000;

/** Appends one entry, keeping the newest MAX_ENTRIES. Pure: the caller stores the result. */
export function append(list: UsageEntry[], e: UsageEntry): UsageEntry[] {
  const out = [...list, e];
  return out.length > MAX_ENTRIES ? out.slice(out.length - MAX_ENTRIES) : out;
}

const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Net credits spent (spends minus refunds) per local day for the last `days` days, oldest first. */
export function perDay(list: UsageEntry[], days = 7, now = new Date()): { day: string; spent: number }[] {
  const out: { day: string; spent: number }[] = [];
  for (let i = days - 1; i >= 0; i--) { const d = new Date(now); d.setDate(d.getDate() - i); out.push({ day: day(d), spent: 0 }); }
  const idx = new Map(out.map((x, i) => [x.day, i]));
  for (const e of list) {
    const i = idx.get(day(new Date(e.at)));
    if (i === undefined) continue;
    if (e.kind === 'spend') out[i].spent += e.credits; else if (e.kind === 'refund') out[i].spent -= e.credits;
  }
  for (const x of out) x.spent = Math.max(0, x.spent);
  return out;
}

/** Net credits per model over the given entries, largest first. */
export function perModel(list: UsageEntry[]): { model: string; spent: number; answers: number }[] {
  const m = new Map<string, { spent: number; answers: number }>();
  for (const e of list) {
    if (!e.model || (e.kind !== 'spend' && e.kind !== 'refund')) continue;
    const x = m.get(e.model) ?? { spent: 0, answers: 0 };
    if (e.kind === 'spend') { x.spent += e.credits; x.answers++; } else { x.spent -= e.credits; if (!e.search) x.answers--; }
    m.set(e.model, x);
  }
  return [...m].map(([model, x]) => ({ model, ...x })).filter((x) => x.answers > 0 || x.spent > 0).sort((a, b) => b.spent - a.spent);
}

/** "1 to 3 credits", or "1 credit" when every price is the same. */
export function span(prices: number[]): string {
  const lo = Math.min(...prices), hi = Math.max(...prices);
  return `${lo === hi ? lo : `${lo}–${hi}`} credit${hi === 1 ? '' : 's'}`;
}

export function spentToday(list: UsageEntry[], now = new Date()): number { return perDay(list, 1, now)[0].spent; }

/** "Low" once the balance covers fewer than three answers with the current model. */
export function isLow(balance: number, costPerAnswer: number): boolean { return balance > 0 && balance < 3 * Math.max(1, costPerAnswer); }
