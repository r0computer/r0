// PHALA-relay: which relay this device's requests go through.
//   "r0"      r0's own relay (app.r0.computer/api/relay): r0 sees the IP address and an encrypted message.
//   "enclave" the relay r0 deploys in an enclave at Phala Cloud: Phala's network sees the IP address, r0's servers do
//             not. The device checks it (quote, code hash in r0's key log and allowed by r0's app contract on Base,
//             that contract owned by the owner wallet) when the app opens and then on a fixed clock while it is open
//             (REVIEW-D), never because of a message or a key press: the time of a check says nothing about when
//             someone is about to write. A message waits for a check that is missing; it starts one only after a
//             failed one. The check's own reads go through r0's relay, never through the relay being checked.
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
export const ENCLAVE_RELAY_WORDS = "r0 deploys this relay in an enclave at Phala Cloud. Our relay can't log your IP address with your chats. Phala's gateway opens this connection, so Phala's network sees your IP address. A web page cannot see which certificate it got. The SDK and the command line can, and they check it. Opening the app and free credits reach r0 directly, and while few people use this relay, r0 could match requests to them by time. A model's check goes through the relay in use. The public Base node mainnet.base.org sees your IP address whenever your device checks the relay: when the app opens, every 9 minutes while it is open and when the page comes back after that, never because of a message.";
/** REVIEW-D: the one line where people pick the relay (only where the enclave relay is offered). */
export const ENCLAVE_RELAY_LINE = 'Phala sees your IP address and not your message; r0 does not see your IP address with your chats. Only the SDK and the command line can check that the connection ends inside the enclave.';
export const R0_RELAY_WORDS = "r0's own relay: r0 sees your IP address and an encrypted message, never both the message and who sent it to the model.";
export const USE_R0_ONCE = "Use r0's relay for this session";

const PREF = 'r0-relay';
const FALLBACK = 'r0-relay-fallback';
export type RelayKind = 'r0' | 'enclave';

let last: RelayCheck | undefined;
let inflight: Promise<RelayCheck> | undefined;
let checker: ((c: Config) => Promise<RelayCheck>) | undefined;
const listeners = new Set<(e: RelayDown | undefined) => void>();
const checked = new Set<(r: RelayCheck) => void>();
/** REVIEW-D: the clock runs a check this often, a little under RELAY_RECHECK_MS, so a message always finds one that is
 *  under 10 minutes old while the app is open. */
export const RELAY_CLOCK_MS = RELAY_RECHECK_MS - 60_000;
let clockCfg: Config | undefined, clockStop: (() => void) | undefined, waiters: (() => void)[] = [];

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
  if (v === 'enclave' && clockCfg && activeRelay(clockCfg) === 'enclave') void runCheck(clockCfg).catch(() => {}); // a choice in Settings, not a message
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

/** Told about every finished check (Settings shows the latest). */
export function onRelayCheck(f: (r: RelayCheck) => void): () => void { checked.add(f); return () => { checked.delete(f); }; }

/** One check now (the clock, the app opening, a choice in Settings, or a message after a failed check). */
function runCheck(c: Config, tell = true): Promise<RelayCheck> {
  if (!checker) return Promise.reject(new RelayDown(undefined, false));
  return (inflight ??= checker(c).then((r) => {
    last = r;
    if (r.ok) emit(undefined); else if (tell) emit(new RelayDown(r, false));
    for (const f of checked) f(r);
    return r;
  }).finally(() => { inflight = undefined; const w = waiters; waiters = []; for (const f of w) f(); }));
}

/** REVIEW-D: checks the enclave relay when the app opens, then every RELAY_CLOCK_MS while the page is open, and when a
 *  phone brings the page back after its last check ran out. Nothing else starts a check except a choice in Settings
 *  and a message after a failed check. Returns the stop function. */
export function startRelayClock(c: Config, every = RELAY_CLOCK_MS, now = () => Date.now()): () => void {
  clockStop?.();
  clockCfg = c;
  const run = () => { if (activeRelay(c) === 'enclave') void runCheck(c).catch(() => {}); };
  run();
  const t = setInterval(run, every);
  const doc = typeof document === 'undefined' ? undefined : document;
  const shown = () => { if (doc?.visibilityState === 'visible' && (!last || now() - last.at >= every)) run(); };
  doc?.addEventListener('visibilitychange', shown);
  const stop = () => { clearInterval(t); doc?.removeEventListener('visibilitychange', shown); if (clockStop === stop) { clockStop = undefined; clockCfg = undefined; } };
  clockStop = stop;
  return stop;
}

/** Before a request through the enclave relay: a check that passed less than 10 minutes ago. A missing one is waited
 *  for (the clock's, never started by the message); only after a failed check does a message start a new one. */
export async function ensureRelay(c: Config, strict: boolean, now = Date.now()): Promise<RelayCheck> {
  if (last?.ok && now - last.at < RELAY_RECHECK_MS) return last;
  if (!checker) throw new RelayDown(undefined, strict);
  let r: RelayCheck, own = false;
  if (inflight) r = await inflight;
  else if (last && !last.ok) { own = true; r = await runCheck(c, false); }
  else {
    if (!clockStop) startRelayClock(c); // the app starts the clock when it opens; this only covers a page that did not
    else await new Promise<void>((res) => { waiters.push(res); });
    r = inflight ? await inflight : last ?? await runCheck(c);
  }
  if (!r.ok) { const e = new RelayDown(r, strict); if (own) emit(e); throw e; } // a check of the clock has told already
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
export function resetRelayChoice() { clockStop?.(); last = undefined; inflight = undefined; checker = undefined; listeners.clear(); checked.clear(); waiters = []; }
