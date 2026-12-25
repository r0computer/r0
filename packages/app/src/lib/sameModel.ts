// U-picker: one row per model. When several providers serve the same open weights, the picker shows the model once
// and r0 picks the provider: the best check result in this browser first, then the speed measured on this device.
// The provider is named only in the verification sheet and the receipt. Pure functions, no network.
import type { Verified } from './verify.ts';
import type { LastCheck } from './lastChecks.ts';
import { onlyNotes } from './plainChecks.ts';
import { summary, type SpeedLog } from './speed.ts';

type M = { id: string; weights?: string; images?: boolean; checkedAt?: string; checkedPartly?: boolean; busy?: unknown };

/** Models with equal open weights are the same model (ids differ per provider). */
export const sameModelKey = (m: { id: string; weights?: string }) => (m.weights || m.id).toLowerCase();

/** Lower is better: verified, verified with notes (or demo), checked before on this device, partly verified,
 *  passed r0's server check only, not known yet, failed. */
export function checkRank(v?: Verified, last?: LastCheck, serverAt?: string, partly?: boolean): number {
  if (v && !v.unreached) {
    if (v.state === 'verified') return 0;
    if (v.state === 'demo' || (v.state === 'degraded' && onlyNotes(v))) return 1;
    if (v.state === 'degraded') return 3;
    return 9;
  }
  return last ? 2 : serverAt ? (partly ? 4.5 : 4) : 5;
}

/** The member r0 would use: best check result, then fastest measured first words, then the one already in use,
 *  then catalog order. With needImages, members that cannot read images come last. */
export function bestOf<T extends M>(ms: T[], vmap: Record<string, Verified | undefined>, last: Record<string, LastCheck> = {}, speeds: SpeedLog = {}, prefer?: string, needImages = false): T {
  const speed = (m: T) => summary(speeds[m.id])?.firstS ?? Infinity;
  const key = (m: T, i: number): number[] => [needImages && !m.images ? 1 : 0, checkRank(vmap[m.id], last[m.id], m.checkedAt, m.checkedPartly), m.busy ? 1 : 0 /* NIGHT-1j: a provider that keeps failing goes after one that answers equally well checked */, speed(m), m.id === prefer ? 0 : 1, i];
  const keyed = ms.map((m, i) => ({ m, k: key(m, i) }));
  keyed.sort((a, b) => { for (let j = 0; j < a.k.length; j++) if (a.k[j] !== b.k[j]) return a.k[j] - b.k[j]; return 0; });
  return keyed[0].m;
}

/** One row per model, in the order each model first appears. Each row is the member r0 would use. */
export function oneRowPerModel<T extends M>(models: T[], vmap: Record<string, Verified | undefined>, last: Record<string, LastCheck> = {}, speeds: SpeedLog = {}, current?: string): { row: T; members: T[] }[] {
  const by = new Map<string, T[]>();
  for (const m of models) { const k = sameModelKey(m); (by.get(k) ?? by.set(k, []).get(k)!).push(m); }
  return [...by.values()].map((members) => ({ row: bestOf(members, vmap, last, speeds, current), members }));
}

/** U-websearch: where to search when the current model cannot: the same open weights at a provider with web search,
 *  else the cheapest model that has it. */
export function webTarget<T extends M & { webSearch?: number; credits: number }>(models: T[], current: string): T | undefined {
  const cur = models.find((m) => m.id === current), can = models.filter((m) => m.webSearch);
  return (cur && can.find((m) => sameModelKey(m) === sameModelKey(cur))) ?? [...can].sort((a, b) => a.credits - b.credits)[0];
}

/** U-picker: the model to switch to when a sibling of the current one now has a strictly better check result
 *  and the current one is not verified (failed, partly verified, or not known yet on this device). Speed alone
 *  never switches a chat that is already set. */
export function betterSibling<T extends M>(models: T[], current: string, vmap: Record<string, Verified | undefined>, last: Record<string, LastCheck> = {}): T | undefined {
  const cur = models.find((m) => m.id === current);
  if (!cur) return undefined;
  const sibs = models.filter((m) => sameModelKey(m) === sameModelKey(cur));
  if (sibs.length < 2) return undefined;
  const best = bestOf(sibs, vmap, last, {}, current);
  const now = checkRank(vmap[cur.id], last[cur.id], cur.checkedAt, cur.checkedPartly);
  // A model verified now, or verified before on this device and being checked again, is kept.
  return best.id !== current && now >= 3 && checkRank(vmap[best.id], last[best.id], best.checkedAt, best.checkedPartly) < now ? best : undefined;
}

/** NIGHT-1e: where a picture can go when the current model cannot read images: the same open weights at a provider
 *  that reads them, else the model that reads images with the best check result on this device, then the cheapest. */
export function imageTarget<T extends M & { credits: number }>(models: T[], current: string, vmap: Record<string, Verified | undefined> = {}, last: Record<string, LastCheck> = {}): T | undefined {
  const cur = models.find((m) => m.id === current), can = models.filter((m) => m.images);
  const same = cur ? can.filter((m) => sameModelKey(m) === sameModelKey(cur)) : [];
  if (same.length) return bestOf(same, vmap, last);
  const rank = (m: T) => checkRank(vmap[m.id], last[m.id], m.checkedAt, m.checkedPartly);
  return can.map((m, i) => ({ m, i })).sort((a, b) => rank(a.m) - rank(b.m) || a.m.credits - b.m.credits || a.i - b.i)[0]?.m;
}
