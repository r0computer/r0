// PHALA-relay: the light part of the enclave relay check (no verifier code), for the app's first load.
import type { Check } from './types.ts';

/** The device checks the relay again after this long (and before the first relayed request of a session). */
export const RELAY_RECHECK_MS = 10 * 60_000;

export interface RelayCheck { ok: boolean; simulated: boolean; compose?: string; checks: Check[]; summary: string; at: number }

/** Plain words for a failed check, shown with "The enclave relay is not answering". */
export function relayFailWords(r: RelayCheck): string {
  const bad = r.checks.find((c) => c.status === 'fail');
  return bad ? `${bad.label}: no${bad.detail ? ` (${bad.detail})` : ''}` : r.summary;
}
