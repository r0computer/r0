// U-find: narrows the model list by words and by filter chips. Pure, on this device only: what is typed goes nowhere.
import type { Verified } from './verify.ts';
import { onlyNotes } from './plainChecks.ts';

type M = { id: string; name: string; family?: string; weights?: string; credits: number; images?: boolean; e2ee?: string; reasoning?: boolean; code?: boolean; quick?: string };
export type FilterId = 'images' | 'cheap' | 'coding' | 'reasoning' | 'verified' | 'shielded' | 'pq';
/** Filters about the hardware check: they leave out every Shielded model (none runs in checked hardware). */
export const HW_ONLY: FilterId[] = ['verified', 'pq'];
/** Search and chips appear from this many rows on. */
export const SEARCH_FROM = 7;
export const LOW_COST = 2;

/** The key exchange to the enclave uses ML-KEM-768: hybrid with X25519 at Tinfoil (EHBP), alone at Chutes. */
export function postQuantum(m: { e2ee?: string }): boolean { return m.e2ee === 'ehbp' || m.e2ee === 'chutes-v1'; }

/** "Verified" means the green badge: this browser's own check passed, with provider notes at most. */
const TEST: Record<FilterId, (m: M, v?: Verified) => boolean> = {
  images: (m) => !!m.images,
  cheap: (m) => m.credits <= LOW_COST, // "Small and cheap": 1 or 2 credits a message
  // S1-more: a coding model by its flag or its name; a model that thinks: it takes a reasoning setting (Shielded) or
  // has a least thinking level (Verified, U-effort)
  coding: (m) => !!m.code || /\b(?:code|coder|codex|codestral|devstral)\b/i.test(`${m.name} ${m.weights ?? ''}`),
  reasoning: (m) => !!m.reasoning || m.quick !== undefined,
  verified: (_m, v) => v?.state === 'verified' || (v?.state === 'degraded' && onlyNotes(v)),
  pq: postQuantum,
  shielded: () => true, // S1-look: picks the Shielded section; the picker applies it, not narrow()
};
const LABEL: Record<FilterId, string> = { images: 'Reads images', cheap: 'Small and cheap', coding: 'Coding', reasoning: 'Reasoning', verified: 'Verified', shielded: 'Shielded', pq: 'Post-quantum' };
export const FILTERS = (Object.keys(LABEL) as FilterId[]).map((id) => ({ id, label: LABEL[id] }));

/** Letters and digits only, so "qwen3.6", "qwen 3.6" and "Qwen-3.6" find the same rows. */
const flat = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Models that match every typed word and every chosen filter, in the given order. */
export function narrow<T extends M>(models: T[], q: string, on: FilterId[], vmap: Record<string, Verified | undefined>): T[] {
  const words = q.split(/\s+/).map(flat).filter(Boolean);
  return models.filter((m) => {
    const hay = flat(`${m.family ?? ''} ${m.name} ${m.weights ?? ''}`);
    return words.every((w) => hay.includes(w)) && on.every((f) => TEST[f](m, vmap[m.id]));
  });
}

/** NIGHT-1g: two releases of the same model are named alike with only a 4-digit release number at the end
 *  ("DeepSeek V4.1 Flash 1017" and "... 1214"), which tells a new user nothing. When the list holds more than one such
 *  release, the highest number is the latest. Returns the tag for `m` (or nothing when it has no listed sibling). */
export function releaseTag(m: { name: string }, list: { name: string }[]): { text: string; why: string } | undefined {
  const parse = (n: string) => /^(.+?)\s+(\d{4})$/.exec(n.trim());
  const me = parse(m.name);
  if (!me) return undefined;
  const nums = [...new Set(list.map((o) => parse(o.name)).filter((x): x is RegExpExecArray => !!x && x[1] === me[1]).map((x) => Number(x[2])))];
  if (nums.length < 2) return undefined;
  const latest = Number(me[2]) === Math.max(...nums);
  const others = nums.filter((n) => n !== Number(me[2])).sort((a, b) => a - b).map((n) => String(n).padStart(4, '0')).join(', ');
  return latest
    ? { text: 'Latest release', why: `${me[1]} is listed in ${nums.length} releases; ${me[2]} is the latest (also listed: ${others}).` }
    : { text: 'Earlier release', why: `${me[1]} is listed in ${nums.length} releases; ${me[2]} is an earlier one (also listed: ${others}).` };
}
