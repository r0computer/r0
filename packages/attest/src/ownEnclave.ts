// r0's own enclave (planned; see docs/own-enclave.md): one small open model in an Intel TDX confidential VM that r0
// rents, serving requests sealed with EHBP to a hybrid post-quantum key (X-Wing) that is born inside the VM.
//
// Attestation document (GET /attestation?nonce=<64 hex> on the enclave):
//   { v: 1, kind: 'r0-own-enclave', tee: 'tdx' | 'simulated', model, kem: 0x647a, ehbpKey: hex,
//     build: { compose: <sha256 hex of the deployed compose file>, image?: 'sha256:…' }, quote?: hex }
//   report_data (64 bytes) = SHA-512("r0-own-enclave-v1" || nonce || SHA-256(ehbpKey) || compose)
// So one quote binds: this request (nonce), the key messages are sealed to, and the exact deployment.
// The browser checks the quote to Intel's root (DCAP), debug off, the binding, and that the compose hash and the VM
// measurement are ones r0 published. 'simulated' documents (tests, local runs) are never shown as verified.
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { concat, enc, hexToBytes, bytesToHex } from './bytes.ts';
import { parseTdxQuote } from './tdx.ts';
import { verifyDcap, type CollateralFetcher } from './dcap.ts';
import { KEM_XWING } from './hpke.ts';
import { replayRtmrs, rtmr3Events, type DstackEvent } from './dstack.ts';
import { summarize, type Check, type VerificationResult } from './types.ts';

export const OWN_PROVIDER = 'r0-own';
export const OWN_LABEL = 'r0-own-enclave-v1';
export interface OwnEnclaveDoc { v: 1; kind: 'r0-own-enclave'; tee: 'tdx' | 'simulated'; model: string; kem: number; ehbpKey: string; build: { compose: string; image?: string }; quote?: string; reportData?: string;
  /** dstack event log: RTMR3 records the compose hash at boot, so the configuration is measured, not just reported */
  eventLog?: DstackEvent[] }
export interface Published { compose: string[]; mrTd?: string[]; rtmr?: string[][] }

export function reportDataFor(nonceHex: string, ehbpKeyHex: string, composeHex: string): string {
  return bytesToHex(sha512(concat(enc.encode(OWN_LABEL), hexToBytes(nonceHex), sha256(hexToBytes(ehbpKeyHex)), hexToBytes(composeHex))));
}

export async function verifyOwnEnclave(doc: OwnEnclaveDoc, nonce: string, model: string, o: { fetchCollateral: CollateralFetcher; published: Published; me?: string; now?: number }): Promise<VerificationResult> {
  const by = o.me ?? 'your device';
  const checks: Check[] = [];
  const add = (id: string, label: string, status: Check['status'], detail?: string, who = by) => checks.push({ id, label, status, detail, by: who });
  const base = { provider: OWN_PROVIDER, model, nonce, verifiedAt: new Date().toISOString() };
  const shapeOk = doc?.kind === 'r0-own-enclave' && doc.v === 1 && /^[0-9a-f]+$/.test(doc.ehbpKey ?? '') && /^[0-9a-f]{64}$/.test(doc.build?.compose ?? '');
  if (!shapeOk) return { ...base, state: 'failed', checks: [{ id: 'report', label: 'Enclave returned an attestation document', status: 'fail', by }], summary: 'Verification failed: nothing was sent' };
  add('report', 'Report is for the selected model', doc.model === model ? 'pass' : 'fail', doc.model);
  add('pq', 'Messages are encrypted to a hybrid post-quantum key (X25519 + ML-KEM-768)', doc.kem === KEM_XWING && doc.ehbpKey.length === 1216 * 2 ? 'pass' : 'fail');
  const expect = reportDataFor(nonce, doc.ehbpKey, doc.build.compose);
  add('code', 'The deployed configuration is one r0 published', o.published.compose.includes(doc.build.compose) ? 'pass' : 'fail', `compose ${doc.build.compose.slice(0, 16)}…`);

  if (doc.tee === 'simulated') {
    add('simulated', 'SIMULATED ENCLAVE: no hardware, for tests and local runs only', 'warn', 'no CPU vendor signature', 'r0');
    add('binding', 'Request nonce, sealing key and configuration are bound together', doc.reportData === expect ? 'pass' : 'fail');
    const failed = summarize(checks) === 'failed';
    return { ...base, state: failed ? 'failed' : 'demo', checks, summary: failed ? 'Verification failed: nothing was sent' : 'Simulated enclave: not private',
      identity: failed ? undefined : { provider: OWN_PROVIDER, model, teeType: 'none (simulated)', rtmr: [], measurement: doc.build.compose, composeHash: doc.build.compose, e2eeKey: doc.ehbpKey, e2eeKem: 'xwing' } };
  }

  let td;
  const quote = /^[0-9a-f]+$/.test(doc.quote ?? '') ? hexToBytes(doc.quote!) : new Uint8Array();
  try { td = parseTdxQuote(quote); } catch (e: any) { add('intel', 'Hardware quote is signed by Intel (TDX, chain to Intel root CA)', 'fail', e.message); }
  if (td) {
    const d = await verifyDcap(quote, o.fetchCollateral, o.now);
    add('intel', 'Hardware quote is signed by Intel (TDX, chain to Intel root CA)', d.ok ? (d.status === 'UpToDate' ? 'pass' : 'warn') : 'fail', d.ok ? `TCB status ${d.status}` : d.error);
    add('debug', 'Enclave is not in debug mode', td.debug ? 'fail' : 'pass', `td_attributes ${td.tdAttributes}`);
    add('binding', 'Quote was made just now for this request and binds the sealing key and configuration', td.reportData === expect ? 'pass' : 'fail');
    const mOk = !o.published.mrTd?.length || o.published.mrTd.includes(td.mrTd);
    const rOk = !o.published.rtmr?.length || o.published.rtmr.some((r) => r.join() === [td.rtmr0, td.rtmr1, td.rtmr2].join());
    if (Array.isArray(doc.eventLog) && doc.eventLog.length) {
      try {
        const r = replayRtmrs(doc.eventLog);
        const okR = [td.rtmr0, td.rtmr1, td.rtmr2, td.rtmr3].every((x, i) => x === r[i]);
        const measured = rtmr3Events(doc.eventLog)['compose-hash'] ?? ''; // throws on a bad digest or a repeated boot event
        add('eventlog', 'Boot event log replays to the measured registers in the quote', okR ? 'pass' : 'fail');
        add('compose', 'The configuration was measured at boot (not only reported)', okR && measured === doc.build.compose ? 'pass' : 'fail', `measured ${measured.slice(0, 16)}…`);
      } catch (e: any) { add('eventlog', 'Boot event log replays to the measured registers in the quote', 'fail', e.message); }
    } else add('compose', 'The configuration was measured at boot (not only reported)', 'warn', 'no boot event log: the configuration hash is reported by the measured image');
    add('measurement', 'The VM firmware and image are ones r0 published', o.published.mrTd?.length ? (mOk && rOk ? 'pass' : 'fail') : 'warn', `MRTD ${td.mrTd.slice(0, 16)}…`);
  }
  const state = summarize(checks);
  const measurement = td ? bytesToHex(sha256(hexToBytes(td.mrTd + td.rtmr0 + td.rtmr1 + td.rtmr2 + doc.build.compose))) : '';
  return { ...base, state, checks, summary: state === 'failed' ? 'Verification failed: nothing was sent' : state === 'verified' ? "Verified: running in r0's hardware enclave" : 'Verified with warnings',
    identity: state === 'failed' ? undefined : { provider: OWN_PROVIDER, model, teeType: 'Intel TDX', mrTd: td?.mrTd, rtmr: td ? [td.rtmr0, td.rtmr1, td.rtmr2, td.rtmr3] : [], composeHash: doc.build.compose, measurement, e2eeKey: doc.ehbpKey, e2eeKem: 'xwing', quoteHash: bytesToHex(sha256(quote)) } };
}
