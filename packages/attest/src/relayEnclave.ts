// PHALA-relay: the enclave relay. r0 deploys packages/relay into an Intel TDX confidential VM at Phala Cloud (dstack),
// so that no r0 server sees the IP address of a chat request. The device checks the relay before its first relayed
// request of a session and every 10 minutes after:
//
//   GET <relay origin>/attestation?nonce=<64 hex>
//   { v: 2, kind: 'r0-relay-enclave', tee: 'tdx' | 'simulated', compose: <sha256 hex of app-compose.json>,
//     tlsKey: <sha256 hex of the TLS public key (SPKI DER) the enclave made at boot>,
//     quote?: hex, eventLog?: DstackEvent[], reportData?: hex (simulated only) }
//   report_data (64 bytes) = SHA-512("r0-relay-enclave-v2" || nonce || compose || tlsKey)
//
// PHALA-relay2: who opens the connection. A web page goes through Phala's own gateway (TLS ends at Phala, so Phala's
// network sees the IP address; a page cannot see which certificate it got). The SDK and the command line use Phala's
// pass-through port (the "s" port), where TLS ends inside the enclave with the key named in the quote: they compare
// the key of their own connection with tlsKey before they send anything, and refuse another key.
//
// Checks, in order: the document answers this nonce; Intel signed the quote (DCAP chain to Intel's root); the TD is
// not in debug mode; the report data binds this nonce, compose hash and TLS key; (SDK/CLI) the TLS key of this
// connection is that key; the boot event log replays to the quote's RTMR0-3; the compose hash measured at boot (RTMR3
// event "compose-hash") is the one claimed; the app id measured at boot is r0's app contract on Base; that hash is in
// r0's public key log (kind "relay-compose"); the app contract allows it; the app contract is owned by r0's delay
// contract (contracts/src/R0RelayDelay.sol: its runtime code hash is RELAY_DELAY_CODEHASH, its delay at least 48
// hours, its owner the owner wallet, its app this app contract); the running hash was announced there at least 48
// hours before it was allowed. A simulated document is never a pass.
import { sha512 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { concat, enc, hexToBytes, bytesToHex } from './bytes.ts';
import { parseTdxQuote } from './tdx.ts';
import { verifyDcap, type CollateralFetcher, type DcapResult } from './dcap.ts';
import { replayRtmrs, rtmr3Events, type DstackEvent } from './dstack.ts';
import type { Check } from './types.ts';
import type { RelayCheck, RelayDelayState } from './relayWords.ts';
export { RELAY_RECHECK_MS, relayFailWords, type RelayCheck, type RelayDelayState } from './relayWords.ts';

export const RELAY_ENCLAVE_LABEL = 'r0-relay-enclave-v2';
export const OWNER_WALLET = '0x638F3ddC0D44Eb30CBc999de1700D96Fe40195B7';
/** keccak256 of R0RelayDelay's runtime code (solc 0.8.28, optimizer 200, cancun), the same for every copy. Also in
 *  contracts/test/R0RelayDelay.t.sol, which compares it with the compiled code. */
export const RELAY_DELAY_CODEHASH = 'dc175771bbedf00e6a90ba3dc5febb9dfc180b52d68ee4bf8275cd58ec148766';
export const RELAY_DELAY_SECONDS = 48 * 3600;

export interface RelayEnclaveDoc { v: 2; kind: 'r0-relay-enclave'; tee: 'tdx' | 'simulated'; compose: string; tlsKey: string; quote?: string; eventLog?: DstackEvent[]; reportData?: string }

/** What /config says about the enclave relay. The device checks every field against the quote, the key log and Base. */
export interface EnclaveRelayInfo {
  /** Phala's gateway (TLS ends at Phala), for web pages: https://<app id>-8080.dstack-base-prod7.phala.network */
  origin: string;
  /** PHALA-relay2: Phala's pass-through port, where TLS ends inside the enclave (SDK and command line):
   *  https://<app id>-8443s.dstack-base-prod7.phala.network */
  tlsOrigin?: string;
  /** The dstack app contract on Base (also the app id the dstack OS measures at boot). */
  appContract: string;
  chainId: number;
  /** The owner wallet of r0's delay contract, which owns the app contract: it alone can announce new code. */
  owner: string;
  /** Set only when TASK.md has RELAY ON: the enclave relay is the default for everyone. */
  default?: boolean;
}

export function relayReportData(nonceHex: string, composeHex: string, tlsKeyHex: string): string {
  return bytesToHex(sha512(concat(enc.encode(RELAY_ENCLAVE_LABEL), hexToBytes(nonceHex), hexToBytes(composeHex), hexToBytes(tlsKeyHex))));
}

const sel = (sig: string) => bytesToHex(keccak_256(enc.encode(sig))).slice(0, 8);
/** dstack's app contract (DstackApp): allowedComposeHashes(bytes32) -> bool, owner() -> address. */
export const SEL_ALLOWED = sel('allowedComposeHashes(bytes32)');
export const SEL_OWNER = sel('owner()');
/** R0RelayDelay's reads. */
export const SEL_D = {
  app: sel('app()'), delay: sel('DELAY()'), announcedAt: sel('announcedAt(bytes32)'), allowedAt: sel('allowedAt(bytes32)'),
  announcedBlock: sel('announcedBlock(bytes32)'), waiting: sel('waiting()'), changes: sel('waitingChangeList()'),
};
export const TOPIC_ANNOUNCED = '0x' + bytesToHex(keccak_256(enc.encode('HashAnnounced(bytes32,uint64,string)')));
const SLOW_CALLS: Record<string, string> = {
  [sel('transferOwnership(address)')]: "A move of r0's app contract to a new owner",
  [sel('addDevice(bytes32)')]: 'A new machine for the relay',
  [sel('setAllowAnyDevice(bool)')]: 'A change of which machines may run the relay',
};
export type EthCall = (to: string, data: string) => Promise<string>;
/** Any other read on Base (eth_getCode, eth_getLogs), through r0's relay or any node. */
export type EthRead = (method: string, params: unknown[]) => Promise<any>;


export interface RelayCheckOpts {
  info: EnclaveRelayInfo;
  /** Compose hashes logged in r0's public key log under "relay-compose" (the device's own checked copy). */
  logged: string[] | undefined;
  fetchCollateral: CollateralFetcher;
  /** A read on Base (eth_call at "latest"), through r0's relay or any node. */
  call: EthCall;
  /** eth_getCode (required: the delay contract's code is compared with the published one) and eth_getLogs (links). */
  read?: EthRead;
  /** SDK and command line: the SHA-256 (hex) of the TLS public key their own connection to the relay got. A web page
   *  cannot see it and leaves this out. */
  connKey?: () => string | undefined;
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
  let delay: RelayDelayState | undefined;
  const done = (simulated = false): RelayCheck => {
    const failed = checks.some((c) => c.status === 'fail');
    const ok = !failed && (!simulated || !!o.allowSimulated);
    return { ok, simulated, compose: doc?.compose, tlsKey: doc?.tlsKey, delay, checks, at,
      summary: failed ? 'The enclave relay failed its check' : simulated ? 'Simulated enclave relay: no hardware, for local tests only' : 'Enclave relay checked' };
  };
  if (doc?.kind !== 'r0-relay-enclave' || doc.v !== 2 || !/^[0-9a-f]{64}$/.test(doc.compose ?? '') || !/^[0-9a-f]{64}$/.test(doc.tlsKey ?? '')) {
    add('report', 'The relay answered with an attestation document', 'fail', (doc as any)?.v === 1 ? 'an old relay (no TLS key in the quote)' : undefined);
    return done();
  }
  const expect = relayReportData(nonce, doc.compose, doc.tlsKey);
  const tlsCheck = () => {
    if (!o.connKey) return;
    const seen = o.connKey();
    add('relay-tls', "This connection's TLS key is the enclave's key named in the quote", seen === doc.tlsKey ? 'pass' : 'fail',
      seen ? `connection ${seen.slice(0, 12)}…, quote ${doc.tlsKey.slice(0, 12)}…` : 'no TLS connection seen');
  };
  const logged = o.logged;
  add('keylog', "The relay's code hash is in r0's public key log", logged === undefined ? 'fail' : logged.includes(doc.compose) ? 'pass' : 'fail',
    logged === undefined ? 'the key log could not be checked' : `compose ${doc.compose.slice(0, 16)}…`);

  if (doc.tee === 'simulated') {
    add('simulated', 'SIMULATED ENCLAVE RELAY: no hardware, for local tests only', o.allowSimulated ? 'warn' : 'fail');
    add('binding', 'The answer is for this request and names this code hash and TLS key', doc.reportData === expect ? 'pass' : 'fail');
    tlsCheck();
    delay = await contractChecks(doc.compose, o, add);
    return done(true);
  }

  const quote = /^[0-9a-f]+$/.test(doc.quote ?? '') ? hexToBytes(doc.quote!) : new Uint8Array();
  let td;
  try { td = parseTdxQuote(quote); } catch (e: any) { add('intel', 'The hardware quote is signed by Intel (TDX)', 'fail', e.message); return done(); }
  const d = o.dcap ? await o.dcap(quote) : await verifyDcap(quote, o.fetchCollateral, at / 1000);
  add('intel', 'The hardware quote is signed by Intel (TDX)', d.ok ? (d.status === 'UpToDate' ? 'pass' : 'warn') : 'fail', d.ok ? `TCB status ${d.status}` : d.error);
  add('debug', 'The enclave is not in debug mode', td.debug ? 'fail' : 'pass');
  add('binding', 'The quote was made just now for this request and names this code hash and TLS key', td.reportData === expect ? 'pass' : 'fail');
  tlsCheck();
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
  delay = await contractChecks(doc.compose, o, add);
  return done();
}

const word = (hex: string, i: number) => hex.replace(/^0x/, '').slice(i * 64, i * 64 + 64);
const num = (w: string) => w ? Number(BigInt('0x' + w)) : 0;
/** (bytes32[], uint64[]) or (bytes[], uint64[]) from an ABI answer: the second list, and the first as raw items. */
function twoLists(hex: string, bytesFirst: boolean): { first: string[]; second: number[] } {
  const h = hex.replace(/^0x/, '');
  const at = (byte: number) => h.slice(byte * 2, byte * 2 + 64);
  const a = num(at(0)), b = num(at(32));
  const n = num(at(a)), m = num(at(b));
  if (n > 64 || m !== n) throw new Error('bad answer');
  const first: string[] = [];
  for (let i = 0; i < n; i++) {
    if (!bytesFirst) { first.push(at(a + 32 + 32 * i)); continue; }
    const off = a + 32 + num(at(a + 32 + 32 * i));
    first.push(h.slice((off + 32) * 2, (off + 32 + num(at(off))) * 2));
  }
  return { first, second: Array.from({ length: m }, (_, i) => num(at(b + 32 + 32 * i))) };
}
/** The `source` string of a HashAnnounced log (data: readyAt, offset, length, bytes). */
function logSource(data: string): string | undefined {
  try { const len = num(word(data, 2)); const raw = hexToBytes(data.replace(/^0x/, '').slice(192, 192 + len * 2)); return new TextDecoder().decode(raw); } catch { return undefined; }
}

async function contractChecks(compose: string, o: RelayCheckOpts, add: (id: string, label: string, s: Check['status'], d?: string) => void): Promise<RelayDelayState | undefined> {
  const to = o.info.appContract;
  if (!/^0x[0-9a-fA-F]{40}$/.test(to)) { add('contract', "r0's app contract on Base allows this code", 'fail', 'no contract address'); return; }
  try {
    const a = await o.call(to, '0x' + SEL_ALLOWED + compose);
    add('contract', "r0's app contract on Base allows this code", /^0x0*1$/.test(a) ? 'pass' : 'fail', a === '0x' ? 'no contract at that address' : undefined);
  } catch (e: any) { add('contract', "r0's app contract on Base allows this code", 'fail', `Base could not be read (${e?.message ?? e})`); }
  const OWN = 'New relay code can start only 48 hours after it is announced in public';
  let d: string;
  try {
    const w = await o.call(to, '0x' + SEL_OWNER);
    d = '0x' + word(w, 0).slice(-40);
    if (!o.read) throw new Error('no way to read contract code');
    const code = String(await o.read('eth_getCode', [d, 'latest'])).replace(/^0x/, '');
    const codeOk = code.length > 0 && bytesToHex(keccak_256(hexToBytes(code))) === RELAY_DELAY_CODEHASH;
    if (!codeOk) { add('owner', OWN, 'fail', `the app contract's owner ${d.slice(0, 10)}… is not r0's published delay contract`); return; }
    const [appW, delayW, ownerW] = await Promise.all([o.call(d, '0x' + SEL_D.app), o.call(d, '0x' + SEL_D.delay), o.call(d, '0x' + SEL_OWNER)]);
    const want = o.info.owner.toLowerCase();
    const why = '0x' + word(appW, 0).slice(-40) !== to.toLowerCase() ? 'the delay contract is for another app'
      : num(word(delayW, 0)) < RELAY_DELAY_SECONDS ? 'the delay is shorter than 48 hours'
      : '0x' + word(ownerW, 0).slice(-40) !== want || want !== OWNER_WALLET.toLowerCase() ? `the delay contract's owner is not the owner wallet` : undefined;
    add('owner', OWN, why ? 'fail' : 'pass', why ?? `delay contract ${d.slice(0, 10)}…, ${num(word(delayW, 0)) / 3600} hours`);
    if (why) return;
  } catch (e: any) { add('owner', OWN, 'fail', `Base could not be read (${e?.message ?? e})`); return; }
  const state: RelayDelayState = { contract: d, waiting: [], changes: [] };
  const ANN = 'This code was announced at least 48 hours before it could run';
  try {
    const [annW, allW] = await Promise.all([o.call(d, '0x' + SEL_D.announcedAt + compose), o.call(d, '0x' + SEL_D.allowedAt + compose)]);
    const ann = num(word(annW, 0)), all = num(word(allW, 0));
    const ok = ann > 0 && all > 0 && all - ann >= RELAY_DELAY_SECONDS;
    if (all) state.lastChanged = all;
    add('announced', ANN, ok ? 'pass' : 'fail', ok ? `allowed ${new Date(all * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC` : ann ? 'announced, not allowed through the delay contract' : 'never announced in the delay contract');
  } catch (e: any) { add('announced', ANN, 'fail', `Base could not be read (${e?.message ?? e})`); return; }
  // What waits: shown to the user, not a pass or fail.
  try {
    const w = twoLists(await o.call(d, '0x' + SEL_D.waiting), false);
    for (let i = 0; i < w.first.length; i++) state.waiting.push({ hash: w.first[i], readyAt: w.second[i] });
    const c = twoLists(await o.call(d, '0x' + SEL_D.changes), true);
    for (let i = 0; i < c.first.length; i++) state.changes.push({ what: SLOW_CALLS[c.first[i].slice(0, 8)] ?? 'A change', readyAt: c.second[i] });
    if (o.read) for (const x of state.waiting.slice(0, 4)) {
      try {
        const blk = num(word(await o.call(d, '0x' + SEL_D.announcedBlock + x.hash), 0));
        if (!blk) continue;
        const q = '0x' + blk.toString(16);
        const logs = await o.read('eth_getLogs', [{ fromBlock: q, toBlock: q, address: d, topics: [TOPIC_ANNOUNCED, '0x' + x.hash] }]);
        const l = Array.isArray(logs) ? logs[logs.length - 1] : undefined;
        if (l && /^0x[0-9a-f]{64}$/i.test(l.transactionHash)) x.tx = l.transactionHash;
        const src = l ? logSource(String(l.data)) : undefined;
        if (src && /^https:\/\/github\.com\/r0computer\/[\w./#?=&%-]+$/.test(src)) x.source = src;
      } catch { /* the line still shows, without links */ }
    }
  } catch { /* nothing to show */ }
  return state;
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
