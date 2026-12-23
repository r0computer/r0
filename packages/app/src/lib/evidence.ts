// Raw attestation evidence behind answers, kept in the encrypted vault so a check can be redone later, offline
// (`r0 verify-evidence`, or the verify page). One record per verification, shared by the answers it covered; it holds
// the provider's report and Intel/NVIDIA material, never chat text. Kept for the newest MAX verifications; incognito
// chats keep none. Never synced and not part of backups. U-evgone: a record goes when the last stored chat that
// points at it (an answer's verify.nonce) is deleted, by hand, by its timer or through sync, so a deleted or expired
// chat leaves no dated trace of its model check behind.
import * as vault from './vault.ts';
import type { Evidence } from '../../../attest/src/evidence.ts';

const INDEX = 'evidence-index';
export const MAX_EVIDENCE = 20;

/** Nonces this tab saved or reused lately: an answer being written may point at one before its chat is stored. */
const touched = new Map<string, number>();
const IN_USE_MS = 10 * 60_000;

export async function saveEvidence(e: Evidence): Promise<void> {
  if (!vault.isUnlocked()) return;
  touched.set(e.nonce, Date.now());
  const index = (await vault.get<{ nonce: string; at: string }[]>(INDEX)) ?? [];
  if (index.some((x) => x.nonce === e.nonce)) return;
  await vault.put('ev:' + e.nonce, e);
  index.push({ nonce: e.nonce, at: e.capturedAt });
  const drop = index.splice(0, Math.max(0, index.length - MAX_EVIDENCE));
  for (const d of drop) await vault.del('ev:' + d.nonce);
  await vault.put(INDEX, index);
}

/** Deletes the records for these nonces (all records when `nonces` is 'all'), except those this tab used in the last
 *  10 minutes. Returns how many went. */
export async function forgetEvidence(nonces: Iterable<string> | 'all', now = Date.now()): Promise<number> {
  if (!vault.isUnlocked()) return 0;
  for (const [n, t] of touched) if (now - t > IN_USE_MS) touched.delete(n);
  const index = (await vault.get<{ nonce: string; at: string }[]>(INDEX)) ?? [];
  const want = nonces === 'all' ? undefined : new Set(nonces);
  const drop = index.filter((x) => (!want || want.has(x.nonce)) && !touched.has(x.nonce));
  if (!drop.length) return 0;
  const gone = new Set(drop.map((x) => x.nonce));
  await vault.put(INDEX, index.filter((x) => !gone.has(x.nonce)));
  for (const n of gone) await vault.del('ev:' + n);
  return gone.size;
}

export async function loadEvidence(nonce: string): Promise<Evidence | undefined> {
  if (!/^[0-9a-f]{64}$/i.test(nonce)) return undefined;
  return vault.get<Evidence>('ev:' + nonce);
}

export function evidenceFileName(e: Evidence): string { return `r0-evidence-${e.nonce.slice(0, 8)}.json`; }
