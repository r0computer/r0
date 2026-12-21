// Item 79: how much data privacy padding (steady pace and answer size classes) used on this device. Counted here from
// each answer's stream, kept per local day in the encrypted vault, never sent anywhere. Incognito answers are not counted.
import * as vault from './vault.ts';

export const PAD_KEY = 'pad-usage';
export type PadBook = Record<string, number>; // local day (YYYY-MM-DD) -> padding bytes
const KEEP_DAYS = 60;

const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Adds bytes to today's total and drops days older than KEEP_DAYS. Pure. */
export function addPad(book: PadBook, bytes: number, now = new Date()): PadBook {
  const cut = new Date(now); cut.setDate(cut.getDate() - KEEP_DAYS);
  const keep = day(cut);
  const out: PadBook = {};
  for (const [k, v] of Object.entries(book)) if (/^\d{4}-\d\d-\d\d$/.test(k) && k > keep && Number.isFinite(v) && v > 0) out[k] = v;
  const t = day(now);
  out[t] = (out[t] ?? 0) + bytes;
  return out;
}

/** Padding bytes over the last `days` local days, today included. Pure. */
export function padTotal(book: PadBook | undefined, days = 30, now = new Date()): number {
  if (!book) return 0;
  const from = new Date(now); from.setDate(from.getDate() - (days - 1));
  const first = day(from);
  return Object.entries(book).reduce((s, [k, v]) => (/^\d{4}-\d\d-\d\d$/.test(k) && k >= first && Number.isFinite(v) && v > 0 ? s + v : s), 0);
}

export function formatBytes(n: number): string {
  if (n < 1000) return `${n} bytes`;
  if (n < 1_000_000) return `${Math.round(n / 1000)} KB`;
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0)} MB`;
  return `${(n / 1_000_000_000).toFixed(1)} GB`;
}

export async function recordPad(bytes: number | undefined, incognito: boolean): Promise<void> {
  if (!bytes || bytes < 0 || incognito || !vault.isUnlocked()) return;
  await vault.update<PadBook>(PAD_KEY, (book = {}) => addPad(book, bytes));
}

export async function padLast30(): Promise<number | undefined> {
  if (!vault.isUnlocked()) return undefined;
  return padTotal(await vault.get<PadBook>(PAD_KEY));
}
