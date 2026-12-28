// PHALA-relay: the enclave relay. r0 deploys packages/relay into an Intel TDX confidential VM at Phala Cloud (dstack),
// so that no r0 server sees the IP address of a chat request. The device checks the relay before its first relayed
// request of a session and every 10 minutes after:
//
//   GET <relay origin>/attestation?nonce=<64 hex>
//   { v: 1, kind: 'r0-relay-enclave', tee: 'tdx' | 'simulated', compose: <sha256 hex of app-compose.json>,
//     quote?: hex, eventLog?: DstackEvent[], reportData?: hex (simulated only) }
//   report_data (64 bytes) = SHA-512("r0-relay-enclave-v1" || nonce || compose)
//
// Checks, in order: the document answers this nonce; Intel signed the quote (DCAP chain to Intel's root); the TD is
// not in debug mode; the report data binds this nonce and compose hash; the boot event log replays to the quote's
// RTMR0-3; the compose hash measured at boot (RTMR3 event "compose-hash") is the one claimed; the app id measured at
// boot is r0's app contract on Base; that hash is in r0's public key log (kind "relay-compose"); the app contract
// allows it; the app contract is owned by the owner wallet. A simulated document is never a pass.
import { sha512 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { concat, enc, hexToBytes, bytesToHex } from './bytes.ts';
import { parseTdxQuote } from './tdx.ts';
import { verifyDcap, type CollateralFetcher, type DcapResult } from './dcap.ts';
import { replayRtmrs, rtmr3Events, type DstackEvent } from './dstack.ts';
import type { Check } from './types.ts';
import type { RelayCheck } from './relayWords.ts';
export { RELAY_RECHECK_MS, relayFailWords, type RelayCheck } from './relayWords.ts';

export const RELAY_ENCLAVE_LABEL = 'r0-relay-enclave-v1';
export const OWNER_WALLET = '0x638F3ddC0D44Eb30CBc999de1700D96Fe40195B7';

export interface RelayEnclaveDoc { v: 1; kind: 'r0-relay-enclave'; tee: 'tdx' | 'simulated'; compose: string; quote?: string; eventLog?: DstackEvent[]; reportData?: string }

/** What /config says about the enclave relay. The device checks every field against the quote, the key log and Base. */
export interface EnclaveRelayInfo {
  /** e.g. https://<app id>-8080.dstack-base-prod7.phala.network */
  origin: string;
  /** The dstack app contract on Base (also the app id the dstack OS measures at boot). */
  appContract: string;
  chainId: number;
  /** The owner wallet that alone can approve new code in the contract. */
  owner: string;
  /** Set only when TASK.md has RELAY ON: the enclave relay is the default for everyone. */
  default?: boolean;
}

export function relayReportData(nonceHex: string, composeHex: string): string {
  return bytesToHex(sha512(concat(enc.encode(RELAY_ENCLAVE_LABEL), hexToBytes(nonceHex), hexToBytes(composeHex))));
}

const sel = (sig: string) => bytesToHex(keccak_256(enc.encode(sig))).slice(0, 8);
/** dstack's app contract (DstackApp): allowedComposeHashes(bytes32) -> bool, owner() -> address. */
export const SEL_ALLOWED = sel('allowedComposeHashes(bytes32)');
export const SEL_OWNER = sel('owner()');
export type EthCall = (to: string, data: string) => Promise<string>;

export interface RelayCheckOpts {
  info: EnclaveRelayInfo;
  /** Compose hashes logged in r0's public key log under "relay-compose" (the device's own checked copy). */
  logged: string[] | undefined;
  fetchCollateral: CollateralFetcher;
  /** A read on Base (eth_call at "latest"), through r0's relay or any node. */
  call: EthCall;
  now?: number;
  /** Tests only: replaces the Intel signature check (a synthetic quote has no Intel signature). */
  dcap?: (quote: Uint8Array) => Promise<DcapResult>;
  /** Local runs only: a simulated document counts as a pass with a warning. Never set in a release. */
  allowSimulated?: boolean;
}



export async function verifyRelayEnclave(doc: RelayEnclaveDoc, nonce: string, o: RelayCheckOpts): Promise<RelayCheck> {
  const checks: Check[] = [];
  const add = (id: string, label: string, status: Check['status'], detail?: string) => checks.push({ id, label, status, detail, by: 'your device' });
  const at = o.now ?? Date.now();
  const done = (simulated = false): RelayCheck => {
    const failed = checks.some((c) => c.status === 'fail');
    const ok = !failed && (!simulated || !!o.allowSimulated);
    return { ok, simulated, compose: doc?.compose, checks, at,
      summary: failed ? 'The enclave relay failed its check' : simulated ? 'Simulated enclave relay: no hardware, for local tests only' : 'Enclave relay checked' };
  };
  if (doc?.kind !== 'r0-relay-enclave' || doc.v !== 1 || !/^[0-9a-f]{64}$/.test(doc.compose ?? '')) {
    add('report', 'The relay answered with an attestation document', 'fail');
    return done();
  }
  const expect = relayReportData(nonce, doc.compose);
  const logged = o.logged;
  add('keylog', "The relay's code hash is in r0's public key log", logged === undefined ? 'fail' : logged.includes(doc.compose) ? 'pass' : 'fail',
    logged === undefined ? 'the key log could not be checked' : `compose ${doc.compose.slice(0, 16)}…`);

  if (doc.tee === 'simulated') {
    add('simulated', 'SIMULATED ENCLAVE RELAY: no hardware, for local tests only', o.allowSimulated ? 'warn' : 'fail');
    add('binding', 'The answer is for this request and names this code hash', doc.reportData === expect ? 'pass' : 'fail');
    await contractChecks(doc.compose, o, add);
    return done(true);
  }

  const quote = /^[0-9a-f]+$/.test(doc.quote ?? '') ? hexToBytes(doc.quote!) : new Uint8Array();
  let td;
  try { td = parseTdxQuote(quote); } catch (e: any) { add('intel', 'The hardware quote is signed by Intel (TDX)', 'fail', e.message); return done(); }
  const d = o.dcap ? await o.dcap(quote) : await verifyDcap(quote, o.fetchCollateral, at / 1000);
  add('intel', 'The hardware quote is signed by Intel (TDX)', d.ok ? (d.status === 'UpToDate' ? 'pass' : 'warn') : 'fail', d.ok ? `TCB status ${d.status}` : d.error);
  add('debug', 'The enclave is not in debug mode', td.debug ? 'fail' : 'pass');
  add('binding', 'The quote was made just now for this request and names this code hash', td.reportData === expect ? 'pass' : 'fail');
  if (!Array.isArray(doc.eventLog) || !doc.eventLog.length) {
    add('eventlog', 'The boot event log replays to the measured registers', 'fail', 'no event log');
  } else {
    try {
      const r = replayRtmrs(doc.eventLog);
      const okR = [td.rtmr0, td.rtmr1, td.rtmr2, td.rtmr3].every((x, i) => x === r[i]);
      const ev = rtmr3Events(doc.eventLog);
      add('eventlog', 'The boot event log replays to the measured registers', okR ? 'pass' : 'fail');
      add('compose', 'The code hash was measured at boot', okR && ev['compose-hash'] === doc.compose ? 'pass' : 'fail', `measured ${(ev['compose-hash'] ?? '').slice(0, 16)}…`);
      const appId = (ev['app-id'] ?? '').toLowerCase().replace(/^0x/, '');
      add('app', "The enclave runs as r0's app on Base", okR && appId === o.info.appContract.toLowerCase().replace(/^0x/, '') ? 'pass' : 'fail', `app ${appId.slice(0, 12)}…`);
    } catch (e: any) { add('eventlog', 'The boot event log replays to the measured registers', 'fail', e.message); }
  }
  await contractChecks(doc.compose, o, add);
  return done();
}

async function contractChecks(compose: string, o: RelayCheckOpts, add: (id: string, label: string, s: Check['status'], d?: string) => void) {
  const to = o.info.appContract;
  if (!/^0x[0-9a-fA-F]{40}$/.test(to)) { add('contract', "r0's app contract on Base allows this code", 'fail', 'no contract address'); return; }
  try {
    const a = await o.call(to, '0x' + SEL_ALLOWED + compose);
    add('contract', "r0's app contract on Base allows this code", /^0x0*1$/.test(a) ? 'pass' : 'fail', a === '0x' ? 'no contract at that address' : undefined);
  } catch (e: any) { add('contract', "r0's app contract on Base allows this code", 'fail', `Base could not be read (${e?.message ?? e})`); }
  try {
    const w = await o.call(to, '0x' + SEL_OWNER);
    const owner = '0x' + (w.replace(/^0x/, '').slice(-40));
    const want = o.info.owner.toLowerCase();
    add('owner', 'Only the owner wallet can approve new code', owner.toLowerCase() === want && want === OWNER_WALLET.toLowerCase() ? 'pass' : 'fail', `owner ${owner.slice(0, 10)}…`);
  } catch (e: any) { add('owner', 'Only the owner wallet can approve new code', 'fail', `Base could not be read (${e?.message ?? e})`); }
}

/** Fetches a fresh document from the relay and checks it. Any network error or bad answer is a failed check. */
export async function checkRelayEnclave(o: RelayCheckOpts & { fetchImpl?: typeof fetch; nonce?: string; timeoutMs?: number }): Promise<RelayCheck> {
  const nonce = o.nonce ?? bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
  const f = o.fetchImpl ?? fetch;
  let doc: RelayEnclaveDoc;
  try {
    const r = await f(`${o.info.origin.replace(/\/+$/, '')}/attestation?nonce=${nonce}`, { credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(o.timeoutMs ?? 15_000) } as RequestInit);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    doc = await r.json();
  } catch (e: any) {
    return { ok: false, simulated: false, at: o.now ?? Date.now(), summary: 'The enclave relay is not answering',
      checks: [{ id: 'report', label: 'The relay answered with an attestation document', status: 'fail', detail: String(e?.message ?? e).slice(0, 120), by: 'your device' }] };
  }
  return verifyRelayEnclave(doc, nonce, o);
}
