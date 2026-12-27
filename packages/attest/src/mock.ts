// DEMO MODE ONLY. A fake "enclave" used until a real provider key is configured. It mimics the shape of a real
// attestation (nonce, key binding, OHTTP key) so the whole encrypted path is exercised, but there is NO hardware:
// the "quote" is an Ed25519 signature by a key the r0 gateway holds. The verifier always returns state "demo".
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, concat, enc } from './bytes.ts';
import { summarize, type Check, type VerificationResult } from './types.ts';
import { parseKeyConfig } from './ohttp.ts';
import { deployLogOf, type DeployLog } from './deployLog.ts';

export const MOCK_MEASUREMENT = bytesToHex(sha256(enc.encode('r0-demo-enclave-v1')));

export interface MockReport {
  mock: true;
  model: string;
  measurement: string;
  signing_key: string;     // ed25519 "enclave" key
  report_data: string;     // signing_key || nonce
  quote_sig: string;       // root signature over measurement || report_data (stands in for the Intel signature)
  root_key: string;
  ohttp_key_config: string;
  ohttp_sig: string;       // signing_key signature over key config
  /** Simulated deploy log (item 144 tests); covered by deploy_sig, made with the simulated enclave key. */
  deploy_actions?: unknown[];
  deploy_sig?: string;
}

const deployMsg = (actions: unknown[], nonce: string) => enc.encode(`r0-demo-deploy-log\n${nonce}\n${JSON.stringify(actions)}`);

export function makeMockReport(rootSecret: Uint8Array, enclaveSecret: Uint8Array, model: string, nonce: string, keyConfig: Uint8Array, deployLog?: unknown[]): MockReport {
  const sk = ed25519.getPublicKey(enclaveSecret);
  const rd = concat(sk, hexToBytes(nonce));
  return {
    mock: true, model, measurement: MOCK_MEASUREMENT,
    signing_key: bytesToHex(sk), report_data: bytesToHex(rd),
    quote_sig: bytesToHex(ed25519.sign(concat(hexToBytes(MOCK_MEASUREMENT), rd), rootSecret)),
    root_key: bytesToHex(ed25519.getPublicKey(rootSecret)),
    ohttp_key_config: bytesToHex(keyConfig),
    ohttp_sig: bytesToHex(ed25519.sign(keyConfig, enclaveSecret)),
    ...(deployLog ? { deploy_actions: deployLog, deploy_sig: bytesToHex(ed25519.sign(deployMsg(deployLog, nonce), enclaveSecret)) } : {}),
  };
}

export function verifyMockReport(r: MockReport, nonce: string, model: string): VerificationResult {
  const checks: Check[] = [];
  const by = 'your device';
  const add = (id: string, label: string, ok: boolean, detail?: string) => checks.push({ id, label, status: ok ? 'pass' : 'fail', detail, by });
  checks.push({ id: 'demo', label: 'DEMO MODE: no real enclave. A simulated enclave run by r0 answers with canned text.', status: 'warn', by: 'r0', detail: 'r0 has no provider key configured yet' });
  let ok = false;
  try { ok = ed25519.verify(hexToBytes(r.quote_sig), concat(hexToBytes(r.measurement), hexToBytes(r.report_data)), hexToBytes(r.root_key)); } catch { /* */ }
  add('intel', 'Simulated quote signature (demo key, not Intel)', ok);
  add('fresh', 'Quote was generated just now for this request (our random nonce)', r.report_data.slice(64) === nonce);
  const bound = r.report_data.slice(0, 64) === r.signing_key;
  add('binding', 'Messages are encrypted to the key in the (simulated) quote', bound);
  let kOk = false;
  try { parseKeyConfig(hexToBytes(r.ohttp_key_config)); kOk = ed25519.verify(hexToBytes(r.ohttp_sig), hexToBytes(r.ohttp_key_config), hexToBytes(r.signing_key)); } catch { /* */ }
  add('ohttp-key', 'Simulated enclave OHTTP key is signed by the bound key', kOk);
  add('report', 'Report is for the selected model', r.model === model);
  let deployLog: DeployLog | undefined;
  if (Array.isArray(r.deploy_actions)) {
    let dOk = false;
    try { dOk = bound && ed25519.verify(hexToBytes(r.deploy_sig ?? ''), deployMsg(r.deploy_actions, nonce), hexToBytes(r.signing_key)); } catch { /* */ }
    add('code', 'Simulated deploy log is signed by the bound key for our nonce', dOk, `${r.deploy_actions.length} deploy actions`);
    if (dOk) deployLog = deployLogOf(`demo-${r.measurement.slice(0, 16)}`, r.deploy_actions);
  }
  const failed = summarize(checks) === 'failed';
  return {
    state: failed ? 'failed' : 'demo', provider: 'r0-demo', model, nonce, verifiedAt: new Date().toISOString(), checks,
    summary: failed ? 'Verification failed: nothing was sent' : 'Demo mode: simulated enclave, not private',
    identity: failed ? undefined : { provider: 'r0-demo', model, teeType: 'none (simulated)', rtmr: [], measurement: r.measurement, signingKey: r.signing_key, e2eeKey: bound ? r.signing_key : undefined, ohttpKeyConfig: kOk ? r.ohttp_key_config : undefined, deployLog },
  };
}

// ---- simulated second provider (EHBP, like the real second provider) ----

export const MOCK_EHBP_MEASUREMENT = bytesToHex(sha256(enc.encode('r0-demo-enclave-b-v1')));
export const MOCK_EHBP_HOST = 'demo-b.r0.invalid';

export interface MockEhbpReport {
  mock: true; kind: 'ehbp'; provider: string; host: string; model: string; measurement: string;
  hpke_key: string;        // X-Wing public key messages are sealed to
  report_data: string;     // sha256(hpke_key) || nonce
  quote_sig: string; root_key: string;
}

export function makeMockEhbpReport(rootSecret: Uint8Array, model: string, nonce: string, hpkeKey: Uint8Array, provider = 'r0-demo-b'): MockEhbpReport {
  const rd = concat(sha256(hpkeKey), hexToBytes(nonce));
  return {
    mock: true, kind: 'ehbp', provider, host: MOCK_EHBP_HOST, model, measurement: MOCK_EHBP_MEASUREMENT,
    hpke_key: bytesToHex(hpkeKey), report_data: bytesToHex(rd),
    quote_sig: bytesToHex(ed25519.sign(concat(hexToBytes(MOCK_EHBP_MEASUREMENT), rd), rootSecret)),
    root_key: bytesToHex(ed25519.getPublicKey(rootSecret)),
  };
}

export function verifyMockEhbpReport(r: MockEhbpReport, nonce: string, model: string): VerificationResult {
  const checks: Check[] = [];
  const by = 'your device';
  const add = (id: string, label: string, ok: boolean, detail?: string) => checks.push({ id, label, status: ok ? 'pass' : 'fail', detail, by });
  checks.push({ id: 'demo', label: 'DEMO MODE: no real enclave. A simulated second provider run by r0 answers with canned text.', status: 'warn', by: 'r0', detail: 'r0 has no provider key configured yet' });
  let ok = false;
  try { ok = ed25519.verify(hexToBytes(r.quote_sig), concat(hexToBytes(r.measurement), hexToBytes(r.report_data)), hexToBytes(r.root_key)); } catch { /* */ }
  add('quote', 'Simulated quote signature (demo key, not a CPU vendor)', ok);
  add('fresh', 'Quote was generated just now for this request (our random nonce)', r.report_data.slice(64) === nonce);
  let bound = false;
  try { bound = r.report_data.slice(0, 64) === bytesToHex(sha256(hexToBytes(r.hpke_key))) && r.hpke_key.length === 1216 * 2; } catch { /* */ }
  add('binding', 'Messages are encrypted to the hybrid post-quantum key in the (simulated) quote', bound);
  add('report', 'Report is for the selected model', r.model === model);
  const failed = summarize(checks) === 'failed';
  return {
    state: failed ? 'failed' : 'demo', provider: r.provider, model, nonce, verifiedAt: new Date().toISOString(), checks,
    summary: failed ? 'Verification failed: nothing was sent' : 'Demo mode: simulated enclave, not private',
    identity: failed ? undefined : { provider: r.provider, model, teeType: 'none (simulated)', rtmr: [], measurement: r.measurement, e2eeKey: r.hpke_key, e2eeKem: 'xwing', host: r.host },
  };
}
