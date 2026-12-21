// P3: the model picker should not sit on "Checking hardware…" for a long time (slow phones, slow networks). This
// device remembers the outcome of its last passing check per model, only to label the picker at once
// ("Verified earlier, checking again"). It is never used to encrypt or send: every message still waits for a fresh
// check in this browser (verify.ts keeps passing checks in memory only, CHECK_MAX_AGE_MS). Public data only (model
// ids and check outcomes); erased with the other r0 settings by the panic button.
import type { Verified } from './verify.ts';

export interface LastCheck { state: 'verified' | 'degraded'; at: string; summary: string; provider: string }

const KEY = 'r0-last-checks';
/** Older outcomes are not shown: a week-old pass says little about today's enclave. */
export const LAST_CHECK_MAX_AGE_MS = 7 * 24 * 3600_000;

function read(): Record<string, LastCheck> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch { return {}; }
}
function write(m: Record<string, LastCheck>) { try { localStorage.setItem(KEY, JSON.stringify(m)); } catch { /* storage blocked */ } }

function valid(x: any, now: number): x is LastCheck {
  if (!x || typeof x !== 'object' || (x.state !== 'verified' && x.state !== 'degraded')) return false;
  if (typeof x.summary !== 'string' || x.summary.length > 300 || typeof x.provider !== 'string' || x.provider.length > 100) return false;
  const at = Date.parse(x.at);
  return Number.isFinite(at) && at <= now + 60_000 && now - at < LAST_CHECK_MAX_AGE_MS;
}

/** The remembered outcomes still worth showing, for models in `ids` (others are dropped from storage). */
export function lastChecks(ids?: string[], now = Date.now()): Record<string, LastCheck> {
  const all = read(), out: Record<string, LastCheck> = {};
  for (const [id, x] of Object.entries(all)) if ((!ids || ids.includes(id)) && valid(x, now)) out[id] = x;
  if (Object.keys(out).length !== Object.keys(all).length) write(out);
  return out;
}

/** Records a check's outcome: a pass (full or partial) is remembered; anything else forgets the model. Demo checks are
 *  not real hardware and are never remembered. */
export function rememberCheck(id: string, v: Pick<Verified, 'state' | 'verifiedAt' | 'summary' | 'provider'>): void {
  const m = read();
  if (v.state === 'verified' || v.state === 'degraded') m[id] = { state: v.state, at: v.verifiedAt, summary: v.summary.slice(0, 300), provider: v.provider.slice(0, 100) };
  else delete m[id];
  write(m);
}
