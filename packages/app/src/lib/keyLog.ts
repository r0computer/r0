// Checks r0's public key log before the keys r0 gave this device are trusted (see attest/src/keyLogCheck.ts).
// Everything travels through the relay. The last accepted head is kept on this device, so a log that later shrinks or
// rewrites history is caught. Unreachable log => a warning (sending continues); a contradiction => sending stops.
import { traced } from '../../../attest/src/trace.ts';
import { ohttpJson, gatewayKeyFor } from '../../../attest/src/client.ts';
import { serializeKeyConfig } from '../../../attest/src/ohttp.ts';
import { bytesToHex } from '../../../attest/src/bytes.ts';
import { checkKeyLog, KEYLOG_LABEL, type KeyLogUse, type SeenHead } from '../../../attest/src/keyLogCheck.ts';
import type { KeyLogEntry, KeyLogHead } from '../../../attest/src/tlog.ts';
import type { Check } from '../../../attest/src/types.ts';
import { witnessCheck, TRUSTED_WITNESSES, KEYLOG_ORIGIN } from '../../../attest/src/witness.ts';
import { type Config, ohttp } from './api.ts';
import { activeRelay } from './relayChoice.ts';
import { devicesCheck } from './deviceHeads.ts';
import { isUnlocked } from './vault.ts';
import { storeImportant } from './composeCache.ts';

const SEEN = 'r0-keylog-head';
const MAX_AGE = 10 * 60_000;
/** devicesSkipped: the check ran while the vault was locked (U4: started on the lock screen), so the comparison with
 *  your other devices' heads (kept in the vault) still has to run; keyLogCheck runs it once the vault is open. */
let cache: { at: number; check: Check; witness?: Check; devices?: Check; devicesSkipped?: boolean; head?: KeyLogHead; entries?: KeyLogEntry[] } | undefined;
/** Drops the cached result (for example after sync brought new heads from your other devices). */
export function forgetKeyLog() { cache = undefined; }
let inflight: Promise<Check> | undefined;
let devicesLater: Promise<void> | undefined;

export function lastKeyLog() { return cache; }

let rootP: Promise<string | undefined> | undefined, rootFailed = false;
/** REVIEW-E (the outside reviewer, 1 January): the file list of the build this page runs does not change while the page
 *  is open, so it is read once. Read again with every check it went straight to r0's server, not through the relay in
 *  use: with the enclave relay r0 saw the IP address whenever a check was renewed, and after a pause that is the first
 *  touch or key press. A read that failed is tried again only when `again` says it gives nothing away. */
export function appRoot(again = true): Promise<string | undefined> {
  if (rootFailed && again) { rootP = undefined; rootFailed = false; }
  return (rootP ??= fetch('/build-manifest.json', { cache: 'no-store', credentials: 'omit' }).then((r) => r.json())
    .then((m) => (typeof m.root === 'string' ? m.root as string : undefined)).catch(() => { rootFailed = true; return undefined; }));
}
/** Tests only. */
export function forgetAppRoot() { rootP = undefined; rootFailed = false; }

/** U-keytag: the keys that keep users apart must be the newest of their kind. Relay keys rotate daily and an open tab
 *  may hold the previous one until its next message reloads it, so an old relay key is a warning after the gateway's
 *  1-hour grace; the blind signing keys (credits, Shielded tickets) are rotated rarely, by hand, so an old one stops
 *  sending a day after its successor was logged. */
export const RELAY_NEWEST = { level: 'warn', graceMs: 3600_000 } as const;
export const BLIND_NEWEST = { level: 'fail', graceMs: 24 * 3600_000 } as const;

export function usesFor(c: Config, root?: string): KeyLogUse[] {
  const u: KeyLogUse[] = [
    { kind: 'ohttp-key', value: bytesToHex(serializeKeyConfig(gatewayKeyFor(ohttp(c)))), label: 'relay encryption key', required: true, newest: RELAY_NEWEST },
    { kind: 'credit-issuer-key', value: c.issuerKey, label: 'credit signing key', required: true, newest: BLIND_NEWEST },
    { kind: 'receipt-signer', value: c.receiptSigner, label: 'receipt key', required: true },
  ];
  if (c.receiptPqKeyId) u.push({ kind: 'receipt-pq-key', value: c.receiptPqKeyId, label: 'post-quantum receipt key', required: true });
  if (c.earKey) u.push({ kind: 'ear-key', value: c.earKey, label: 'attestation result key', required: true });
  if (c.checkpointKey) u.push({ kind: 'checkpoint-key', value: c.checkpointKey, label: 'checkpoint key', required: true });
  // S1f: the Shielded blind keys, only while Shielded is listed. A key made for one device would link its messages.
  if (c.shielded?.ticketKey) u.push({ kind: 'shielded-ticket-key', value: c.shielded.ticketKey, label: 'Shielded invite ticket key', required: true, newest: BLIND_NEWEST });
  if (c.shielded?.creditKey) u.push({ kind: 'shielded-credit-key', value: c.shielded.creditKey, label: 'Shielded credit key', required: true, newest: BLIND_NEWEST });
  // SEC-self (review B2): the free trial key; /config is fetched directly, so a trial key made for one address would
  // single out that address's trial messages
  if (c.shielded?.trial?.key) u.push({ kind: 'shielded-trial-key', value: c.shielded.trial.key, label: 'Shielded trial key', required: true, newest: BLIND_NEWEST });
  // SEC-self (F9): the mainnet credit key too, while mainnet purchases are open (MAIN2): a key made for one buyer would
  // link that buyer's messages to the purchase.
  if (c.main2?.key) u.push({ kind: 'main2-credit-key', value: c.main2.key, label: 'mainnet credit key', required: true, newest: BLIND_NEWEST });
  // PHALA-shield: a forwarder build named in /config must be in the public log too (the device seals only to a logged one)
  for (const v of c.shielded?.seal?.compose ?? []) u.push({ kind: 'forwarder-compose', value: v, label: 'Shielded forwarder build', required: true });
  if (root) u.push({ kind: 'app-build', value: root, label: 'this app build', required: false });
  return u;
}

/** `viaR0`: through r0's own relay (PHALA-relay: the enclave relay's check reads the log before the relay is trusted). */
export async function keyLogCheck(c: Config, force = false, viaR0 = false): Promise<Check> {
  if (cache && !force && Date.now() - cache.at < MAX_AGE) {
    if (cache.devicesSkipped && isUnlocked()) await (devicesLater ??= addDevices(c, cache).finally(() => { devicesLater = undefined; }));
    return cache.check;
  }
  if (inflight && !force) return inflight;
  inflight = run(c, true, true, viaR0).finally(() => { inflight = undefined; });
  return inflight;
}

/** Item 75: before a message is retried with a rotated relay key, that key (and the rest of the new configuration)
 *  must be in r0's public key log, and the log must still check out. Throws when it is not, or cannot be checked. */
export class KeyNotLogged extends Error {}
export async function checkRotatedKey(n: Config, old?: Config): Promise<void> {
  // Review 80a: a rotation replaces the relay keys only. A new configuration that also names another log signer,
  // credit key or checkpoint key would have its new log checked against keys it chose itself: refuse it.
  const changed = old && (['receiptSigner', 'issuerKey', 'checkpointKey'] as const).filter((k) => (old[k] ?? '') !== (n[k] ?? ''));
  if (changed && changed.length) throw new KeyNotLogged(`r0 sent a new relay key together with other new keys (${changed.join(', ')}), so the message was not sent. Reload the app to check the new keys first.`);
  const check = await run(n, false);
  const cur = cache;
  if (check.status === 'fail') throw new KeyNotLogged(`r0 sent a new relay key that failed the public key log check (${check.detail ?? 'no detail'}), so the message was not sent`);
  if (!cur?.entries) throw new KeyNotLogged(`r0 sent a new relay key that could not be checked against its public key log (${check.detail ?? 'log unavailable'}), so the message was not sent. Try again.`);
  const other = [cur.witness, cur.devices].find((x) => x?.status === 'fail');
  if (other) throw new KeyNotLogged(`r0's key log was contradicted (${other.detail ?? other.label}) while checking a new relay key, so the message was not sent`);
}

// U-speed2 (owner: "make the key log download smaller"): the entries of the last log that checked out are kept on
// this device (r0- prefix: a panic wipe removes them), so a check downloads only entries added since (the log had 473,
// about 104 KB, on 2026-12-23; usually 0-3 are new). The whole log is still checked against the signed head every
// time: the cached entries plus the new ones must give the signed root. If that fails, the log is downloaded in full
// once and checked again, so a damaged cache can never pass a check or hide a changed log.
const ENTRIES_KEY = 'r0-keylog-entries';
function cachedEntries(): KeyLogEntry[] {
  try { const v = JSON.parse(localStorage.getItem(ENTRIES_KEY) ?? 'null'); return v?.v === 1 && Array.isArray(v.entries) ? v.entries : []; } catch { return []; }
}
function keepEntries(entries: KeyLogEntry[]): void {
  storeImportant(ENTRIES_KEY, JSON.stringify({ v: 1, entries })); // full or private mode: download in full next time
}

const loadSig = () => import('../../../attest/src/ethSig.ts');

async function run(c: Config, retry = true, useCache = true, viaR0 = false): Promise<Check> {
  const o = ohttp(c, retry, viaR0);
  // U5: the signature code downloads while the log is fetched, not after. NIGHT-1ah: a small module, not all of viem.
  const sigP = traced('keylog load signature check', loadSig()); sigP.catch(() => {});
  let head: KeyLogHead, entries: KeyLogEntry[] = [], fromCopy = 0;
  try {
    const h = await ohttpJson(o, 'GET', '/keylog/head');
    if (h.status !== 200) throw new Error(`status ${h.status}`);
    head = h.data;
    const kept = useCache ? cachedEntries() : [];
    if (kept.length <= head.size) { entries = kept; fromCopy = kept.length; } // a log shorter than the copy: in full
    const fetch = async () => {
      while (entries.length < head.size) {
        const r = await ohttpJson(o, 'GET', `/keylog/entries?start=${entries.length}&end=${head.size}`);
        if (r.status !== 200 || !Array.isArray(r.data?.entries) || !r.data.entries.length) throw new Error('entries unavailable');
        entries = entries.concat(r.data.entries);
      }
    };
    await traced(`keylog fetch ${head.size - entries.length} of ${head.size}`, fetch());
  } catch (e: any) {
    const check: Check = { id: 'keylog', label: KEYLOG_LABEL, status: 'warn', detail: `the key log could not be loaded (${e?.message ?? e})`, by: 'your device' };
    cache = { at: Date.now(), check };
    return check;
  }
  const { verifyEthMessage } = await sigP;
  let previous: SeenHead | undefined;
  try { previous = JSON.parse(localStorage.getItem(SEEN) ?? 'null') ?? undefined; } catch { previous = undefined; }
  const res = await traced('keylog check ' + entries.length + ' entries', checkKeyLog({
    head, entries, expectSigner: c.receiptSigner, uses: usesFor(c, await appRoot(viaR0 || activeRelay(c) !== 'enclave')), previous,
    verifySig: async (message, signature, address) => verifyEthMessage(address, message, signature), // NIGHT-1ah: not all of viem
  }));
  if (!res.ok && fromCopy) { // maybe the kept entries (decided per run: another check may have removed the copy already)
    try { localStorage.removeItem(ENTRIES_KEY); } catch { /* */ }
    return run(c, retry, false, viaR0);
  }
  if (res.ok) keepEntries(entries);
  // Independent witnesses: only meaningful once the log itself checked out.
  let witness: Check | undefined;
  if (res.ok) {
    let cosigs: unknown[] = [];
    if (TRUSTED_WITNESSES.length) try { const w = await ohttpJson(o, 'GET', '/keylog/cosignatures'); if (w.status === 200 && Array.isArray(w.data?.cosignatures)) cosigs = w.data.cosignatures; } catch { /* counted as missing */ }
    witness = witnessCheck({ head, entries, cosigs, trusted: TRUSTED_WITNESSES, origin: KEYLOG_ORIGIN }); // pinned, not from config (review 69a)
  }
  // Remember this head as the baseline only if no witness contradicts it (a contradicted head must not become "previous").
  if (res.ok && res.accept && witness?.status !== 'fail') storeImportant(SEEN, JSON.stringify(res.accept)); // private mode: not kept
  // Your other devices' heads (from encrypted sync) must be states of this same log.
  let devices: Check | undefined, devicesSkipped = false;
  if (res.ok && witness?.status !== 'fail') {
    if (!isUnlocked()) devicesSkipped = true;
    else devices = await runDevices(c, o, head, entries);
  }
  cache = { at: Date.now(), check: res.check, witness, devices, devicesSkipped, head, entries };
  return res.check;
}

async function runDevices(c: Config, o: ReturnType<typeof ohttp>, head: KeyLogHead, entries: KeyLogEntry[]): Promise<Check | undefined> {
  const { verifyEthMessage } = await loadSig();
  try {
    return await devicesCheck({ head, entries, signer: c.receiptSigner,
      verifySig: async (message, signature, address) => verifyEthMessage(address, message, signature), // NIGHT-1ah: not all of viem
      proof: async (first, second) => { const r = await ohttpJson(o, 'GET', `/keylog/consistency?first=${first}&second=${second}`); if (r.status !== 200) throw new Error(`status ${r.status}`); return r.data?.proof; } });
  } catch { return undefined; }
}

/** U4: the part of a lock-screen check that needs the vault, run on the same accepted log once it is open. */
async function addDevices(c: Config, k: NonNullable<typeof cache>): Promise<void> {
  if (!k.head || !k.entries) { k.devicesSkipped = false; return; }
  k.devices = await runDevices(c, ohttp(c), k.head, k.entries);
  k.devicesSkipped = false;
}
