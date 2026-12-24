// SA-syncreplay: deletions in the merged lists (folders, personas, address book, memory notes). A list keeps the ids of
// items deleted on any device, so an older copy of the list (from a device that was offline, or replayed by the sync
// server) cannot bring them back. The list of ids has to stay bounded; it used to keep the alphabetically last 500, so
// a deletion made a minute ago could be the one dropped, and the next old copy brought the item back.
// Now each id carries the time it was deleted, and the bound keeps the newest: newest time first, then id. Every device
// ranks the same way, so devices that saw the same deletions keep the same ones and stop rewriting each other's list.
// Ids from older app versions or old backups have no time and rank last.
import * as vault from './vault.ts';
import { okDate } from './chatSchema.ts';

export const TOMB_CAP = 1000;
/** Deletion time per id (ISO). */
export type When = Record<string, string>;

const later = (a: string | undefined, b: string | undefined) => ((a ?? '') > (b ?? '') ? a : b);

/** Times from another device: well-formed and not more than a day ahead, so a bad clock cannot pin its ids. */
export function cleanWhen(x: unknown, now = Date.now()): When {
  const out: When = {};
  if (!x || typeof x !== 'object' || Array.isArray(x)) return out;
  for (const [id, t] of Object.entries(x as Record<string, unknown>)) if (id.length <= 64 && okDate(t, now)) out[id] = t;
  return out;
}

/** The `cap` newest deletions, ids sorted; times only for the ids kept. */
export function keepNewest(ids: Iterable<string>, at: When, cap = TOMB_CAP): { ids: string[]; at: When } {
  const all = [...new Set(ids)];
  const kept = all.length <= cap ? all : [...all].sort((a, b) => (at[b] ?? '').localeCompare(at[a] ?? '') || a.localeCompare(b)).slice(0, cap);
  const out: When = {};
  for (const id of kept) if (at[id]) out[id] = at[id];
  return { ids: kept.sort(), at: out };
}

/** Joins two sets of times; the later time wins for an id both have. */
export function joinWhen(a: When, b: When): When {
  const out: When = { ...a };
  for (const [id, t] of Object.entries(b)) out[id] = later(out[id], t)!;
  return out;
}

export const removedKey = (list: string) => list + '-removed';
const atKey = (list: string) => list + '-removed-at';

export async function removedAt(list: string): Promise<When> { return (await vault.get<When>(atKey(list))) ?? {}; }

/** Writes the deletions of a list: times first, so ids are never kept without the time that protects them. */
export async function store(list: string, ids: string[], at: When): Promise<void> {
  let all: When = {};
  await vault.update<When>(atKey(list), (old) => (all = joinWhen(old ?? {}, at)));
  let kept: string[] = [];
  await vault.update<string[]>(removedKey(list), (old) => (kept = keepNewest([...(old ?? []), ...ids], all).ids));
  const keep = new Set(kept);
  await vault.update<When>(atKey(list), (old) => Object.fromEntries(Object.entries(old ?? {}).filter(([id]) => keep.has(id))));
}

/** Marks items deleted on this device now. */
export async function markRemoved(list: string, ids: string[], now = new Date().toISOString()): Promise<void> {
  if (!ids.length) return;
  const at = joinWhen(await removedAt(list), Object.fromEntries(ids.map((id) => [id, now])));
  await store(list, ids, at);
}
