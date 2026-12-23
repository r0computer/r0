// P6b: Chutes models reached directly (not through NEAR's gateway). The device checks one instance's evidence and, once
// r0's gateway has the provider's instance list (needs r0's API key), encrypts straight to that instance's ML-KEM-768
// key, so the encryption ends inside the model's confidential VM.
//
// Input (the gateway passes the provider's answers through unchanged, wrapped):
//   { provider: 'chutes', model, chute_id, evidence: <one item of GET /chutes/{id}/evidence?nonce=>,
//     instance?: { instance_id, e2e_pubkey, config_id }  (from GET /e2e/instances, needs the API key),
//     image_digests?: [{ version, image_digest }],         (GET /chutes/image_digests, public)
//     batch?: { root, path }                                (P6j, nonceBatch.ts: one report for several devices) }
// Evidence item: { tee_type, quote (base64 TDX), gpu_evidence[], workload, gpu_evidence_raw, nvswitch_evidence_raw,
//   instance_id, certificate (base64 DER), signature (base64), attested_body (base64 JSON { evidence, nonce }) }.
//
// report_data[32:64] = SHA256(DER SPKI of certificate). report_data[0:32] depends on the VM image version, chosen
// from the matched published measurement (never from whether `workload` is present):
//   before 1.6.0: n = SHA256(utf8(nonce_hex || e2e_pubkey_b64)); workload must be absent.
//   1.6.0 and later: SHA256(n || d || c || k || g || s) with d = image digest bytes, c = SHA256(chute_id),
//   k = SHA256(config_id), g = SHA256(gpu_evidence_raw), s = SHA256(nvswitch_evidence_raw); GPU nonce = n.
// The certificate's RSA key signs attested_body, which must carry the same quote and our nonce.
// Source: the provider's MIT reference verifier and docs (research/p6-chutes-phala.md); r0's own code.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, enc, dec } from './bytes.ts';
import { parseCert } from './der.ts';
import { CHUTES_MEASUREMENTS, CHUTES_MEASUREMENTS_READ, type ChutesMeasurement } from './chutesMeasurements.ts';
import type { ChutesSteps, NearVerifyOptions } from './near.ts';
import type { VerificationResult } from './types.ts';
import { reportNonce } from './nonceBatch.ts';

export const CHUTES_PROVIDER = 'chutes';
export const WORKLOAD_V = '1.6.0';
const MLKEM768_PK = 1184;

function b64(s: unknown): Uint8Array | undefined {
  if (typeof s !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(s) || s.length % 4) return undefined;
  try { return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); } catch { return undefined; }
}
const cat = (...xs: Uint8Array[]) => { const o = new Uint8Array(xs.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of xs) { o.set(x, i); i += x.length; } return o; };
const h = (s: string) => sha256(enc.encode(s));

/** U-chutespinwatch: the registers of a quote that Intel signed but whose VM image is not among r0's pins (the provider
 *  may have moved to a new image), read back from the check's own wording above; undefined for any other result. */
export function unknownChutesImage(v: { checks: { id: string; status: string; detail?: string }[] } | undefined): { mrtd: string; rtmr3: string } | undefined {
  const c = v?.checks.find((x) => x.id === 'compose' && x.status === 'fail');
  const m = /^MRTD ([0-9a-f]{16})…, RTMR3 ([0-9a-f]{16})… match none of the /.exec(c?.detail ?? '');
  return m ? { mrtd: m[1], rtmr3: m[2] } : undefined;
}

/** Semver-ish compare of "1.6.0"-style versions. */
export function versionAtLeast(v: string, min: string): boolean {
  const a = v.split('.').map((x) => parseInt(x, 10) || 0), b = min.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) { if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0); }
  return true;
}

/** n = SHA256(nonce_hex || e2e_pubkey_b64) (32 bytes). */
export const chutesN = (nonce: string, pkB64: string) => h(nonce.toLowerCase() + pkB64);

/** report_data[0:32] for the 1.6.0 layout. */
export function workloadReportData(n: Uint8Array, w: { image_digest: string; chute_id: string; config_id: string }, gpuRaw: string, nvswitchRaw: string): string {
  const d = hexToBytes(String(w.image_digest).replace(/^sha256:/, ''));
  if (d.length !== 32) throw new Error('image digest is not sha256');
  return bytesToHex(sha256(cat(n, d, h(w.chute_id), h(w.config_id), h(gpuRaw), h(nvswitchRaw))));
}

async function rsaVerify(spki: Uint8Array, sig: Uint8Array, data: Uint8Array): Promise<boolean> {
  try {
    const k = await crypto.subtle.importKey('spki', spki.slice() as any, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', k, sig.slice() as any, data.slice() as any);
  } catch { return false; }
}

export async function verifyChutesDirect(r: any, o: NearVerifyOptions, s: ChutesSteps): Promise<VerificationResult> {
  const { add, done } = s;
  const e = r?.evidence;
  const reportOk = r?.model === o.model && typeof r?.chute_id === 'string' && e && typeof e.quote === 'string';
  add('report', 'Provider returned an enclave report for this model', reportOk ? 'pass' : 'fail',
    reportOk ? `chute ${String(r.chute_id).slice(0, 36)}, instance ${String(e.instance_id).slice(0, 36)}` : 'no evidence for this model');
  if (!reportOk) return done();
  if (e.tee_type && e.tee_type !== 'tdx') { add('quote', 'Quote parses as Intel TDX', 'fail', `tee_type ${String(e.tee_type).slice(0, 10)} is not supported by r0 yet`); return done(); }

  const quote = b64(e.quote);
  if (!quote) { add('quote', 'Quote parses as Intel TDX', 'fail', 'quote is not base64'); return done(); }
  const it = await s.intelStep(quote);
  if (!it) return done();
  const { td, intelTcb, module } = it;
  const rd = td.reportData.toLowerCase();

  // Which VM image runs: all five registers must equal one published entry pinned in r0's code.
  const lc = (x: string) => x.toLowerCase();
  const hit: ChutesMeasurement | undefined = CHUTES_MEASUREMENTS.find((m) => m.mrtd === lc(td.mrTd) && m.rtmr0 === lc(td.rtmr0) && m.rtmr1 === lc(td.rtmr1) && m.rtmr2 === lc(td.rtmr2) && m.rtmr3 === lc(td.rtmr3));
  const gpus = Array.isArray(e.gpu_evidence) ? e.gpu_evidence : [];
  if (!hit) {
    add('compose', 'Enclave runs a VM image the provider published (firmware, kernel, boot files, file system)', 'fail',
      `MRTD ${lc(td.mrTd).slice(0, 16)}…, RTMR3 ${lc(td.rtmr3).slice(0, 16)}… match none of the ${CHUTES_MEASUREMENTS.length} values r0 pinned on ${CHUTES_MEASUREMENTS_READ}`);
    return done();
  }
  // An instance may use only some of the host's GPUs (a 1-GPU model on an 8-GPU machine), never more, never none.
  const gpusOk = gpus.length >= 1 && (hit.gpuCount == null || gpus.length <= hit.gpuCount);
  add('compose', 'Enclave runs a VM image the provider published (firmware, kernel, boot files, file system)', gpusOk ? 'pass' : 'fail',
    `VM image ${hit.version}, ${hit.name}, ${gpus.length} GPU${gpus.length === 1 ? '' : 's'} for this model${gpusOk ? '' : ` (the machine has ${hit.gpuCount ?? '?'})`}; published values pinned in r0 on ${CHUTES_MEASUREMENTS_READ}`);
  const v16 = versionAtLeast(hit.version, WORKLOAD_V);

  // The certificate key is bound in the quote, and it signed a body carrying this quote and our nonce: the attested VM
  // answered just now, for this request.
  const certDer = b64(e.certificate);
  let spki: Uint8Array | undefined;
  try { spki = certDer ? parseCert(certDer).spki : undefined; } catch { spki = undefined; }
  const certOk = !!spki && bytesToHex(sha256(spki)) === rd.slice(64, 128);
  add('tls', "The enclave's certificate key is in the signed quote", certOk ? 'pass' : 'fail', certOk ? undefined : 'certificate missing or not bound');
  // P6j: the nonce the report must carry: ours, or the root our nonce provably went into.
  const rn = reportNonce(o.nonce, r.batch);
  let body: any;
  const bodyBytes = b64(e.attested_body), sig = b64(e.signature);
  const signed = !!(certOk && spki && bodyBytes && sig) && await rsaVerify(spki, sig, bodyBytes);
  try { body = bodyBytes ? JSON.parse(dec.decode(bodyBytes)) : undefined; } catch { body = undefined; }
  const sq = body?.evidence?.quote ?? body?.evidence?.tdx_quote;
  const sameQuote = typeof sq === 'string' && sq === e.quote;
  const fresh = signed && sameQuote && !!rn && typeof body?.nonce === 'string' && body.nonce.toLowerCase() === rn;
  add('fresh', 'Quote was generated just now for this request (our random nonce)', fresh ? 'pass' : 'fail',
    !signed ? (sig ? 'the signature over the evidence does not verify with the attested key' : 'no signature over the evidence') : !sameQuote ? 'the signed evidence carries a different quote' : !rn ? 'the proof that our nonce is part of the shared one does not hold'
      : `nonce ${o.nonce.slice(0, 16)}…${r.batch ? `, combined with other devices' into ${rn.slice(0, 16)}…` : ''}, signed by the attested key`);

  // Key binding: needs the instance's ML-KEM key, which only the provider's instance list (r0's API key) gives.
  const inst = r.instance;
  const pk: string | undefined = inst && inst.instance_id === e.instance_id && typeof inst.e2e_pubkey === 'string' ? inst.e2e_pubkey : undefined;
  const pkBytes = pk ? b64(pk) : undefined;
  const n = pk && rn ? chutesN(rn, pk) : undefined;
  const w = e.workload;
  let expected: string | undefined;
  let workloadOk = false;
  if (v16) {
    const wOk = w && typeof w.image_digest === 'string' && typeof w.chute_id === 'string' && typeof w.config_id === 'string';
    if (!wOk) add('workload', 'The report names the model that runs in this enclave', 'fail', `VM image ${hit.version} must name its workload; it does not`);
    else {
      const chuteOk = w.chute_id === r.chute_id;
      const cfgOk = !inst || inst.config_id === undefined || inst.config_id === w.config_id;
      const listed = Array.isArray(r.image_digests) ? r.image_digests.some((x: any) => x?.image_digest === w.image_digest) : undefined;
      workloadOk = chuteOk && cfgOk && listed !== false;
      add('workload', 'The report names the model that runs in this enclave', !chuteOk || !cfgOk || listed === false ? 'fail' : listed ? 'pass' : 'warn',
        !chuteOk ? `report names chute ${String(w.chute_id).slice(0, 36)}, not ${String(r.chute_id).slice(0, 36)}`
          : !cfgOk ? 'the configuration id differs from the instance list'
          : listed === false ? `image ${String(w.image_digest).slice(0, 23)}… is not in the provider's published list for this model`
          : `chute ${w.chute_id.slice(0, 8)}…, image ${String(w.image_digest).slice(0, 23)}…${listed ? " (in the provider's published list, fetched through r0's relay)" : '; published image list not available'}; the model code inside the image and the weights are not measured`);
      if (n && wOk) { try { expected = workloadReportData(n, w, String(e.gpu_evidence_raw ?? ''), String(e.nvswitch_evidence_raw ?? '')); } catch { expected = undefined; } }
    }
  } else {
    if (w) add('workload', 'The report names the model that runs in this enclave', 'fail', `VM image ${hit.version} cannot name its workload, but the evidence claims one`);
    else add('workload', 'The report names the model that runs in this enclave', 'warn', `VM image ${hit.version} does not name the model: which model runs is stated by the provider (fetched through r0's relay), not measured`);
    if (n) expected = bytesToHex(n);
  }
  const bound = !!expected && expected === rd.slice(0, 64) && pkBytes?.length === MLKEM768_PK;
  if (!pk) add('binding', 'Your messages are encrypted to a key that only this enclave holds (key is in the signed quote)', 'skip', "checked when r0 has the provider's instance list (needs r0's API key for this provider)");
  else add('binding', 'Your messages are encrypted to a key that only this enclave holds (key is in the signed quote)', bound ? 'pass' : 'fail',
    `ML-KEM-768 (post-quantum) key ${pkBytes ? bytesToHex(sha256(pkBytes)).slice(0, 16) + '…' : 'unreadable'}`);

  add('code', 'Model code and weights are measured', 'warn', v16
    ? "the VM image and the model's container image are bound; the model code delivered at start, the provider's closed runtime library and the weights are not measured"
    : "the model's container is loaded after boot and is not part of the measurement");
  s.policySteps([], undefined);
  const op = s.checks.at(-1)!;
  op.label = op.label.replace('NEAR AI', 'Chutes (machines run by independent operators)');

  // GPUs: NVIDIA's check with nonce n (before 1.6.0 n is report_data[0:32] itself, so it is known without the key).
  const gpuNonce = v16 ? (n ? bytesToHex(n) : undefined) : rd.slice(0, 64);
  let gpuCount: number | undefined, gpuFirmware: any;
  if (!fresh) add('gpu-nonce', 'GPU evidence was produced for our nonce', 'fail', 'quote not fresh');
  else if (!gpuNonce) add('gpu-nonce', 'GPU evidence was produced for our nonce', 'skip', "checked when r0 has the provider's instance list (the GPU nonce includes the instance key)");
  else {
    const arch = typeof gpus[0]?.arch === 'string' ? gpus[0].arch : 'HOPPER';
    const payload = JSON.stringify({ nonce: gpuNonce, arch, evidence_list: gpus.map((g: any) => ({ certificate: g?.certificate, evidence: g?.evidence })) });
    ({ gpuCount, gpuFirmware } = await s.gpuStep({ nvidia_payload: payload }, gpuNonce));
  }
  if (v16 && e.nvswitch_evidence_raw) add('nvswitch', 'NVSwitch evidence', 'skip', "bound in the signed report, but not sent to NVIDIA's service by r0 yet");

  const sendable = fresh && bound && certOk && (!v16 || workloadOk);
  const measurement = bytesToHex(sha256(enc.encode(['chutes', td.mrTd, td.rtmr0, td.rtmr1, td.rtmr2, td.rtmr3, v16 && w ? w.image_digest : ''].join(':'))));
  const res = done({
    provider: CHUTES_PROVIDER, model: o.model, teeType: `Intel TDX + NVIDIA confidential GPU (VM image ${hit.version})`,
    mrTd: td.mrTd, rtmr: [td.rtmr0, td.rtmr1, td.rtmr2, td.rtmr3], measurement,
    quoteHash: bytesToHex(sha256(quote)), gpuCount, gpuFirmware, tdxModule: module, intelTcb,
    ...(sendable ? { e2eeKey: pk, instanceId: String(e.instance_id) } : {}),
  } as any);
  res.provider = CHUTES_PROVIDER;
  // Without the instance key the device cannot send: never "verified" in that case, whatever the other checks say.
  if (!sendable && res.state === 'verified') res.state = 'degraded';
  return res;
}
