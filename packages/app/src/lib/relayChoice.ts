// PHALA-relay: which relay this device's requests go through.
//   "r0"      r0's own relay (app.r0.computer/api/relay): r0 sees the IP address and an encrypted message.
//   "enclave" the relay r0 deploys in an enclave at Phala Cloud: Phala's network sees the IP address, r0's servers do
//             not. The device checks it (quote, code hash in r0's key log and allowed by r0's app contract on Base,
//             that contract owned by the owner wallet) before its first request and every 10 minutes.
// It is a choice in Settings while /config offers it; it becomes the default only when the gateway says so (RELAY ON).
// If the enclave relay does not answer or fails its check, nothing is sent and nothing falls back in silence: the app
// says "The enclave relay is not answering" and offers r0's relay for this session with one tap (not in strict mode).
import type { Config } from './api.ts';
import { RELAY_RECHECK_MS, relayFailWords, isPhalaOrigin, type RelayCheck } from '../../../attest/src/relayWords.ts';
import type { EnclaveRelayInfo } from '../../../attest/src/relayEnclave.ts';

/** The one enclave relay origin this build allows (its CSP connect-src names exactly this origin). Empty: none. */
export const BUILD_RELAY_ORIGIN: string = (import.meta.env?.VITE_R0_ENCLAVE_RELAY as string | undefined) ?? '';
export const NOT_ANSWERING = 'The enclave relay is not answering';
/** PHALA-relay2: the words for each relay (docs/site-copy.md has the same; test/relayWords.test.ts keeps them in step).
 *  The strongest claim allowed is "our relay can't log your IP with your chats", never that r0 never sees it. */
export const ENCLAVE_RELAY_WORDS = "r0 deploys this relay in an enclave at Phala Cloud. Our relay can't log your IP address with your chats. Phala's gateway opens this connection, so Phala's network sees your IP address. A web page cannot see which certificate it got. The SDK and the command line can, and they check it. Opening the app and free credits reach r0 directly, and while few people use this relay, r0 could match requests to them by time. Your device checks the relay before its first message and every 10 minutes.";
export const R0_RELAY_WORDS = "r0's own relay: r0 sees your IP address and an encrypted message, never both the message and who sent it to the model.";
export const USE_R0_ONCE = "Use r0's relay for this session";

const PREF = 'r0-relay';
const FALLBACK = 'r0-relay-fallback';
export type RelayKind = 'r0' | 'enclave';

let last: RelayCheck | undefined;
let inflight: Promise<RelayCheck> | undefined;
let checker: ((c: Config) => Promise<RelayCheck>) | undefined;
const listeners = new Set<(e: RelayDown | undefined) => void>();

/** The relay is offered only when /config names it and this build's CSP allows exactly that origin. */
export function enclaveOffered(c: Config | undefined, buildOrigin = BUILD_RELAY_ORIGIN): EnclaveRelayInfo | undefined {
  const e = c?.enclaveRelay;
  return e && buildOrigin && e.origin === buildOrigin && isPhalaOrigin(e.origin, true) ? e : undefined;
}
export function relayPref(c: Config | undefined): RelayKind {
  let v: string | null = null;
  try { v = localStorage.getItem(PREF); } catch { /* storage blocked */ }
  if (v === 'r0' || v === 'enclave') return v;
  return enclaveOffered(c)?.default ? 'enclave' : 'r0';
}
export function setRelayPref(v: RelayKind) {
  try { localStorage.setItem(PREF, v); sessionStorage.removeItem(FALLBACK); } catch { /* storage blocked */ }
  last = undefined;
  emit(undefined);
}
/** The user tapped "Use r0's relay for this session" (refused in strict mode). */
export function useR0ThisSession() {
  try { sessionStorage.setItem(FALLBACK, '1'); } catch { /* storage blocked */ }
  emit(undefined);
}
function fellBack(): boolean { try { return sessionStorage.getItem(FALLBACK) === '1'; } catch { return false; } }

export function activeRelay(c: Config | undefined): RelayKind {
  return enclaveOffered(c) && relayPref(c) === 'enclave' && !fellBack() ? 'enclave' : 'r0';
}
/** Words for the answer's panel: which relay carried it. */
export function relayLabel(k: RelayKind): string {
  return k === 'enclave' ? 'Enclave relay at Phala Cloud (r0 deploys it; its code hash is approved on Base)' : "r0's relay (r0 sees your IP address, not the message)";
}

export class RelayDown extends Error {
  notSent = true;
  constructor(public check: RelayCheck | undefined, public strict: boolean) {
    super(`${NOT_ANSWERING}${check ? ` (${relayFailWords(check)})` : ''}. Nothing was sent.${strict ? ' Strict mode does not use another relay.' : ` You can ${USE_R0_ONCE.toLowerCase()}.`}`);
  }
}
export function onRelayDown(f: (e: RelayDown | undefined) => void): () => void { listeners.add(f); return () => { listeners.delete(f); }; }
function emit(e: RelayDown | undefined) { for (const f of listeners) f(e); }

/** Set by the app at start (lazy: the check pulls in the TDX verifier). */
export function setRelayChecker(f: (c: Config) => Promise<RelayCheck>) { checker = f; }
export function lastRelayCheck(): RelayCheck | undefined { return last; }

/** Before a request through the enclave relay: a check that passed less than 10 minutes ago, else a fresh one. */
export async function ensureRelay(c: Config, strict: boolean, now = Date.now()): Promise<RelayCheck> {
  if (last?.ok && now - last.at < RELAY_RECHECK_MS) return last;
  if (!checker) throw new RelayDown(undefined, strict);
  inflight ??= checker(c).finally(() => { inflight = undefined; });
  const r = await inflight;
  last = r;
  if (!r.ok) { const e = new RelayDown(r, strict); emit(e); throw e; }
  emit(undefined);
  return r;
}

/** Requests to the enclave relay: a failed connection drops the last check (the next request checks again, and is not
 *  sent unless the relay answers) and says plainly which relay failed. The request may have been on its way, so this
 *  does not say "nothing was sent"; it never goes to another relay by itself. */
export function enclaveFetch(f: typeof fetch = (...a) => fetch(...a)): typeof fetch {
  return (async (u: RequestInfo | URL, init?: RequestInit) => {
    try { return await f(u, init); }
    catch (e: any) {
      if (e?.name === 'AbortError') throw e;
      last = undefined;
      const err = new Error(`${NOT_ANSWERING} (the connection failed). Nothing goes through another relay unless you choose it.`);
      emit(new RelayDown(undefined, false));
      throw err;
    }
  }) as typeof fetch;
}

/** Tests only. */
export function resetRelayChoice() { last = undefined; inflight = undefined; checker = undefined; listeners.clear(); }
