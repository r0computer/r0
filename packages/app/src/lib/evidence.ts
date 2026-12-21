// Raw attestation evidence behind answers, kept in the encrypted vault so a check can be redone later, offline
// (`r0 verify-evidence`, or the verify page). One record per verification, shared by the answers it covered; it holds
// the provider's report and Intel/NVIDIA material, never chat text. Kept for the newest MAX verifications; incognito
// chats keep none. Never synced and not part of backups.
import * as vault from './vault.ts';
import type { Evidence } from '../../../attest/src/evidence.ts';

const INDEX = 'evidence-index';
export const MAX_EVIDENCE = 20;

export async function saveEvidence(e: Evidence): Promise<void> {
  if (!vault.isUnlocked()) return;
  const index = (await vault.get<{ nonce: string; at: string }[]>(INDEX)) ?? [];
  if (index.some((x) => x.nonce === e.nonce)) return;
  await vault.put('ev:' + e.nonce, e);
  index.push({ nonce: e.nonce, at: e.capturedAt });
  const drop = index.splice(0, Math.max(0, index.length - MAX_EVIDENCE));
  for (const d of drop) await vault.del('ev:' + d.nonce);
  await vault.put(INDEX, index);
}

export async function loadEvidence(nonce: string): Promise<Evidence | undefined> {
  if (!/^[0-9a-f]{64}$/i.test(nonce)) return undefined;
  return vault.get<Evidence>('ev:' + nonce);
}

export function evidenceFileName(e: Evidence): string { return `r0-evidence-${e.nonce.slice(0, 8)}.json`; }
