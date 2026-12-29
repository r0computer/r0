// PHALA-relay: the light part of the enclave relay check (no verifier code), for the app's first load.
import type { Check } from './types.ts';

/** The device checks the relay again after this long (and before the first relayed request of a session). */
export const RELAY_RECHECK_MS = 10 * 60_000;

export interface RelayCheck { ok: boolean; simulated: boolean; compose?: string; tlsKey?: string; delay?: RelayDelayState; checks: Check[]; summary: string; at: number }

/** What r0's delay contract says, for "Relay code last changed …" and "New relay code is waiting …". Times in
 *  seconds since 1970 (Base block time). */
export interface RelayDelayState {
  contract: string;
  /** When the running code was allowed. */
  lastChanged?: number;
  waiting: { hash: string; readyAt: number; tx?: string; source?: string }[];
  changes: { what: string; readyAt: number }[];
}


/** Plain words for a failed check, shown with "The enclave relay is not answering". */
export function relayFailWords(r: RelayCheck): string {
  const bad = r.checks.find((c) => c.status === 'fail');
  return bad ? `${bad.label}: no${bad.detail ? ` (${bad.detail})` : ''}` : r.summary;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const day = (s: number) => { const d = new Date(s * 1000); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };
const hhmm = (s: number) => new Date(s * 1000).toISOString().slice(11, 16);

/** PHALA-relay2: "Relay code last changed 3 January 2027". */
export function relayChangedLine(d: RelayDelayState | undefined): string | undefined {
  return d?.lastChanged ? `Relay code last changed ${day(d.lastChanged)} ${new Date(d.lastChanged * 1000).getUTCFullYear()}` : undefined;
}
/** PHALA-relay2: "New relay code is waiting. It can start on 5 January, 14:00 UTC", one line per waiting change. */
export function relayWaitingLines(d: RelayDelayState | undefined): { text: string; tx?: string; source?: string }[] {
  if (!d) return [];
  return [
    ...d.waiting.map((w) => ({ text: `New relay code is waiting. It can start on ${day(w.readyAt)}, ${hhmm(w.readyAt)} UTC`, tx: w.tx, source: w.source })),
    ...d.changes.map((c) => ({ text: `${c.what} is waiting. It can happen on ${day(c.readyAt)}, ${hhmm(c.readyAt)} UTC` })),
  ];
}
/** Base explorer link for a transaction. */
export const baseTxLink = (tx: string) => `https://basescan.org/tx/${tx}`;

/** PHALA-relay2: the relay's addresses must be Phala's (https, under phala.network), so the connection is opened by
 *  Phala's network and never by a server of r0's (which could pass the bytes on and see the address). Local test
 *  addresses only with `local`. */
export function isPhalaOrigin(u: string | undefined, local = false): boolean {
  if (!u) return false;
  let x: URL;
  try { x = new URL(u); } catch { return false; }
  if (local && /^(127\.0\.0\.1|localhost)$/.test(x.hostname) && /^https?:$/.test(x.protocol)) return true;
  return x.protocol === 'https:' && /^[a-z0-9-]+(\.[a-z0-9-]+)*\.phala\.network$/.test(x.hostname) && x.origin === u.replace(/\/+$/, '');
}
