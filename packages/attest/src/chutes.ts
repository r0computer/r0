// NEAR AI models served at a second TEE provider (model_attestations[].provider === "chutes").
// Evidence: { provider, model, instance_id, nonce, e2e_pubkey (base64 ML-KEM-768), quote_b64 (Intel TDX v4),
// gpu_evidence[{certificate, evidence, arch}], certificate_b64, measurement_config, tcb_status, gpu_verdict, verified }.
// Binding (checked live 2026-12-20): report_data[0:32] = sha256(utf8(nonce_hex || e2e_pubkey_b64)),
// report_data[32:64] = sha256(SPKI of certificate_b64), and every GPU report's nonce = report_data[0:32].
// The provider's own fields (verified, tcb_status, gpu_verdict) are never trusted; r0 recomputes everything.
//
// Why these models are not listed even when every check passes: the provider's gateway encrypts to the ML-KEM key
// itself (a client can only route by key; NEAR cloud-api docs/chutes-public-key-routing.md, read 2026-12-20), so the
// message is readable inside that gateway before it reaches the model enclave. r0 lists a model only when the
// device's encryption ends inside the model's enclave.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, enc } from './bytes.ts';
import { parseCert } from './der.ts';
import { CHUTES_MEASUREMENTS, CHUTES_MEASUREMENTS_READ } from './chutesMeasurements.ts';
import type { ChutesSteps, NearVerifyOptions } from './near.ts';
import type { VerificationResult } from './types.ts';

export const CHUTES_E2EE_GAP = "the provider's gateway encrypts your message to this enclave's key itself, so the message is readable inside that gateway first; r0 cannot encrypt to this key from your device yet";

function b64(s: unknown): Uint8Array | undefined {
  if (typeof s !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(s) || s.length % 4) return undefined;
  try { return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); } catch { return undefined; }
}

export async function verifyChutesModel(ma: any, o: NearVerifyOptions, s: ChutesSteps): Promise<VerificationResult> {
  const { add, done } = s;
  add('report', 'Provider returned an enclave report for this model', ma.model === o.model ? 'pass' : 'fail',
    `model = ${String(ma.model).slice(0, 80)}; served at a second provider (chutes)`);
  if (ma.model !== o.model) return done();

  const quote = b64(ma.quote_b64);
  if (!quote) { add('quote', 'Quote parses as Intel TDX', 'fail', 'quote_b64 is not base64'); return done(); }
  const it = await s.intelStep(quote);
  if (!it) return done();
  const { td, intelTcb, module } = it;

  // Freshness and key binding
  const rd = td.reportData.toLowerCase();
  const pk = typeof ma.e2e_pubkey === 'string' ? ma.e2e_pubkey : '';
  const pkBytes = b64(pk);
  const expect = bytesToHex(sha256(enc.encode(o.nonce.toLowerCase() + pk)));
  const fresh = rd.slice(0, 64) === expect;
  add('fresh', 'Quote was generated just now for this request (our random nonce)', fresh ? 'pass' : 'fail', `nonce ${o.nonce.slice(0, 16)}…`);
  const keyOk = fresh && pkBytes?.length === 1184;
  add('binding', 'Enclave encryption key (ML-KEM-768, post-quantum) is in the signed quote', keyOk ? 'pass' : 'fail',
    pkBytes ? `${pkBytes.length}-byte key ${bytesToHex(sha256(pkBytes)).slice(0, 16)}…` : 'no key');
  let certOk = false;
  try { certOk = bytesToHex(sha256(parseCert(b64(ma.certificate_b64) ?? new Uint8Array()).spki)) === rd.slice(64, 128); } catch { certOk = false; }
  add('tls', "Enclave's attestation-service certificate key is in the signed quote", certOk ? 'pass' : 'warn', certOk ? undefined : 'certificate missing or not bound');

  // The gap that keeps these models off the list: the device cannot encrypt to that key through the provider.
  add('e2ee', 'Your device encrypts the message to this enclave, so nobody on the way can read it', 'fail', CHUTES_E2EE_GAP);

  // Which VM image runs in the TD: all five registers must equal one pinned entry (see chutesMeasurements.ts).
  const lc = (x: string) => x.toLowerCase();
  const hit = CHUTES_MEASUREMENTS.find((m) => m.mrtd === lc(td.mrTd) && m.rtmr0 === lc(td.rtmr0) && m.rtmr1 === lc(td.rtmr1) && m.rtmr2 === lc(td.rtmr2) && m.rtmr3 === lc(td.rtmr3));
  const ev = Array.isArray(ma.gpu_evidence) ? ma.gpu_evidence : [];
  if (hit) {
    const gpusOk = hit.gpuCount == null || ev.length === hit.gpuCount;
    add('compose', 'Enclave runs a VM image the provider published (firmware, kernel, boot files, file system)', gpusOk ? 'pass' : 'fail',
      `VM image ${hit.version}, ${hit.name}${gpusOk ? '' : `; expected ${hit.gpuCount} GPUs, evidence for ${ev.length}`}; r0's copy of the published values read ${CHUTES_MEASUREMENTS_READ}`);
  } else {
    add('compose', 'Enclave runs a VM image the provider published (firmware, kernel, boot files, file system)', 'fail',
      `MRTD ${td.mrTd.slice(0, 16)}…, RTMR3 ${td.rtmr3.slice(0, 16)}… match none of the ${CHUTES_MEASUREMENTS.length} values r0 pinned on ${CHUTES_MEASUREMENTS_READ} (claimed profile "${String(ma.measurement_config ?? '').slice(0, 60)}")`);
  }
  add('code', 'Model code and weights are measured', 'warn', "the model's container is loaded after boot and is not part of the measurement (the provider checks its signature at admission; r0 cannot see that)");

  s.policySteps([], undefined);
  s.checks.at(-1)!.label = s.checks.at(-1)!.label.replace('NEAR AI', 'NEAR AI and Chutes');

  // GPUs: same NVIDIA check, nonce = report_data[0:32] (which itself commits to our nonce).
  const arch = typeof ev[0]?.arch === 'string' ? ev[0].arch : 'HOPPER';
  const payload = JSON.stringify({ nonce: rd.slice(0, 64), arch, evidence_list: ev.map((g: any) => ({ certificate: g?.certificate, evidence: g?.evidence })) });
  const { gpuCount, gpuFirmware } = fresh ? await s.gpuStep({ nvidia_payload: payload }, rd.slice(0, 64)) : (add('gpu-nonce', 'GPU evidence was produced for our nonce', 'fail', 'quote not fresh'), {} as any);

  const measurement = bytesToHex(sha256(enc.encode(['chutes', td.mrTd, td.rtmr0, td.rtmr1, td.rtmr2, td.rtmr3].join(':'))));
  return done({
    provider: 'near-ai', model: o.model, teeType: 'Intel TDX + NVIDIA confidential GPU (second provider)',
    mrTd: td.mrTd, rtmr: [td.rtmr0, td.rtmr1, td.rtmr2, td.rtmr3], measurement,
    quoteHash: bytesToHex(sha256(quote)), gpuCount, gpuFirmware, tdxModule: module, intelTcb,
    // no e2eeKey: the app must not send to this model (see CHUTES_E2EE_GAP)
  });
}
