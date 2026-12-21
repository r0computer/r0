// Attestation results in the standard EAR format (IETF RATS "EAT Attestation Results", draft-ietf-rats-ear-04),
// so other tools can read what r0 (or your own computer) concluded about an enclave. One submod per appraised
// enclave; each check is mapped to an AR4SI trustworthiness category. Signed as a JWT with Ed25519 (alg EdDSA).
// The draft is not an RFC yet; the profile tag below names the exact revision this follows.
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, enc } from './bytes.ts';
import type { Check, VerificationResult } from './types.ts';

export const EAR_PROFILE = 'tag:ietf.org,2026:rats/ear#04';
export const EAR_POLICY = 'https://docs.r0.computer/verify.html#r0-policy-v1';
export type Tier = 'none' | 'affirming' | 'warning' | 'contraindicated';
/** AR4SI claim values: 0 no claim, 2 affirming, 32 warning, 96 contraindicated (generic codes per tier). */
const VALUE: Record<Tier, number> = { none: 0, affirming: 2, warning: 32, contraindicated: 96 };
const RANK: Tier[] = ['none', 'affirming', 'warning', 'contraindicated'];

/** Which AR4SI category each r0 check speaks to. Checks not listed (e.g. the operator note) add no claim. */
const CATEGORY: Record<string, string> = {
  intel: 'hardware', amd: 'hardware', quote: 'hardware', gpu: 'hardware', host: 'hardware', envelope: 'hardware',
  fresh: 'instance-identity', 'gpu-nonce': 'instance-identity', binding: 'instance-identity', mrtd: 'instance-identity', registry: 'instance-identity',
  debug: 'configuration', eventlog: 'configuration', compose: 'configuration', report: 'configuration',
  code: 'executables', engine: 'executables', policy: 'executables',
  'ohttp-key': 'runtime-opaque', pq: 'runtime-opaque',
};

const tierOf = (s: Check['status']): Tier => (s === 'pass' ? 'affirming' : s === 'warn' ? 'warning' : s === 'fail' ? 'contraindicated' : 'none');
const worse = (a: Tier, b: Tier): Tier => (RANK.indexOf(a) >= RANK.indexOf(b) ? a : b);
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));

export interface EarClaims {
  eat_profile: string;
  iat: number;
  exp?: number;
  ear_verifier_id: { developer: string; build: string };
  ear_status: Tier;
  submods: Record<string, {
    ear_status: Tier;
    ear_trustworthiness_vector: Record<string, number>;
    ear_appraisal_policy_ids: string[];
    eat_nonce?: string;
    ear_verifier_claims: Record<string, unknown>;
    ear_evidence_claims?: Record<string, unknown>;
  }>;
}

/** Item 74: extra submods named as in the individual Internet-Draft draft-kykdxy-rats-tdx-cgpu-ear-profile-02 (TDX +
 *  confidential GPU), where that draft is concrete: "tdx" with TDX evidence claims (tdx_mrtd, tdx_rtmr0..3, tdx_mrseam,
 *  tdx_tee_tcb_svn) and verifier claims (attester_tcb_status, attester_advisory_ids, tdx_collateral), and "gpu_0",
 *  "gpu_1", ... per GPU. The draft defines no profile value of its own and is not an IETF document, so r0 keeps its
 *  own EAR profile tag and adds these alongside the existing per-enclave submod. */
const TDX_VEC: Record<string, string> = { quote: 'hardware', intel: 'hardware', fresh: 'instance-identity', binding: 'instance-identity', mrtd: 'instance-identity', debug: 'configuration', report: 'configuration', eventlog: 'executables', compose: 'executables', code: 'executables', engine: 'executables' };
const GPU_VEC: Record<string, string> = { gpu: 'hardware', 'gpu-nonce': 'instance-identity' };

function partSubmod(v: VerificationResult, map: Record<string, string>) {
  const vec: Record<string, Tier> = {};
  for (const c of v.checks) { const cat = map[c.id]; if (cat) vec[cat] = worse(vec[cat] ?? 'none', tierOf(c.status)); }
  let status = Object.values(vec).reduce<Tier>((a, b) => worse(a, b), 'none');
  if (v.state === 'demo') status = worse(status, 'warning');
  // Item 74a: a part of a failed appraisal is never better than the whole (a check outside this part's map, such as
  // the host or relay key, may be what failed), so a relying party reading only "tdx" or "gpu_N" cannot accept it.
  if (v.state === 'failed') status = 'contraindicated';
  return { status, vector: Object.fromEntries(Object.entries(vec).filter(([, t]) => t !== 'none').map(([k, t]) => [k, VALUE[t]])) };
}

function cgpuSubmods(v: VerificationResult, nonce: Record<string, string>): EarClaims['submods'] {
  const id = v.identity;
  const out: EarClaims['submods'] = {};
  if (!id || !/TDX/.test(id.teeType) || !id.mrTd) return out;
  const t = partSubmod(v, TDX_VEC);
  out.tdx = {
    ear_status: t.status, ear_trustworthiness_vector: t.vector, ear_appraisal_policy_ids: [EAR_POLICY], ...nonce,
    ear_evidence_claims: {
      tdx_mrtd: id.mrTd, ...Object.fromEntries(id.rtmr.slice(0, 4).map((r, i) => [`tdx_rtmr${i}`, r])),
      ...(id.tdxModule ? { tdx_mrseam: id.tdxModule.mrSeam, tdx_tee_tcb_svn: id.tdxModule.teeTcbSvn } : {}),
    },
    ear_verifier_claims: id.intelTcb ? {
      attester_tcb_status: id.intelTcb.status, attester_advisory_ids: id.intelTcb.advisories,
      ...(id.intelTcb.evaluation !== undefined ? { tdx_collateral: { tcbevaluationdatanumber: id.intelTcb.evaluation } } : {}),
    } : {},
  };
  const g = partSubmod(v, GPU_VEC);
  const n = Math.min(id.gpuCount ?? id.gpuFirmware?.length ?? 0, 64);
  for (let i = 0; i < n; i++) {
    const fw = id.gpuFirmware?.[i];
    out[`gpu_${i}`] = {
      ear_status: g.status, ear_trustworthiness_vector: g.vector, ear_appraisal_policy_ids: [EAR_POLICY], ...nonce,
      // Driver and VBIOS as NVIDIA's signed result reported them (r0's names; the draft has no plain claim for these).
      ear_verifier_claims: fw ? { r0_gpu: { ...(fw.model ? { model: fw.model } : {}), ...(fw.driver ? { driver: fw.driver } : {}), ...(fw.vbios ? { vbios: fw.vbios } : {}) } } : {},
    };
  }
  return out;
}

/** Maps one verification to an EAR claims-set. Demo (simulated) enclaves are never better than "warning". */
export function earFromVerification(v: VerificationResult, o: { build: string; developer?: string; iat?: number; ttlS?: number }): EarClaims {
  const vec: Record<string, Tier> = {};
  for (const c of v.checks) {
    const cat = CATEGORY[c.id];
    if (cat) vec[cat] = worse(vec[cat] ?? 'none', tierOf(c.status));
  }
  let status: Tier = Object.values(vec).reduce<Tier>((a, b) => worse(a, b), 'none');
  if (v.state === 'failed') status = 'contraindicated';
  else if (v.state === 'demo' || v.state === 'degraded') status = worse(status, 'warning');
  if (status === 'none' && v.state === 'verified') status = 'affirming';
  const iat = o.iat ?? Math.floor(Date.now() / 1000);
  const label = `${v.provider}/${v.model}`;
  const nonce: Record<string, string> = /^[0-9a-f]{64}$/i.test(v.nonce) ? { eat_nonce: b64u(hexToBytes(v.nonce)) } : {};
  return {
    eat_profile: EAR_PROFILE, iat, ...(o.ttlS ? { exp: iat + o.ttlS } : {}),
    ear_verifier_id: { developer: o.developer ?? 'https://r0.computer', build: o.build },
    ear_status: status,
    submods: {
      [label]: {
        ear_status: status,
        ear_trustworthiness_vector: Object.fromEntries(Object.entries(vec).filter(([, t]) => t !== 'none').map(([k, t]) => [k, VALUE[t]])),
        ear_appraisal_policy_ids: [EAR_POLICY],
        ...(/^[0-9a-f]{64}$/i.test(v.nonce) ? { eat_nonce: b64u(hexToBytes(v.nonce)) } : {}),
        ear_verifier_claims: { provider: v.provider, model: v.model, state: v.state, ...(v.identity?.measurement ? { measurement: v.identity.measurement } : {}), ...(v.identity?.snpPlatform?.amdOpen?.length ? { attester_advisory_ids: v.identity.snpPlatform.amdOpen } : {}), checks: v.checks.map((c) => ({ id: c.id, status: c.status })) },
      },
      ...cgpuSubmods(v, nonce),
    },
  };
}

export const earKeyId = (publicKeyHex: string) => bytesToHex(sha256(hexToBytes(publicKeyHex))).slice(0, 16);
export const earPublicKey = (secretHex: string) => bytesToHex(ed25519.getPublicKey(hexToBytes(secretHex)));

/** Compact JWS (JWT), alg EdDSA (Ed25519). */
export function signEar(claims: EarClaims, secretHex: string): string {
  const header = { alg: 'EdDSA', typ: 'JWT', kid: earKeyId(earPublicKey(secretHex)) };
  const input = `${b64u(enc.encode(JSON.stringify(header)))}.${b64u(enc.encode(JSON.stringify(claims)))}`;
  return `${input}.${b64u(ed25519.sign(enc.encode(input), hexToBytes(secretHex)))}`;
}

/** Checks the signature (and exp, when present) and returns the claims, or throws. */
export function verifyEar(jwt: string, publicKeyHex: string, nowS = Math.floor(Date.now() / 1000)): EarClaims {
  const parts = jwt.split('.');
  if (parts.length !== 3) throw new Error('not a compact JWT');
  const header = JSON.parse(new TextDecoder().decode(fromB64u(parts[0])));
  if (header.alg !== 'EdDSA') throw new Error('unexpected alg ' + header.alg);
  if (!ed25519.verify(fromB64u(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`), hexToBytes(publicKeyHex))) throw new Error('bad signature');
  const claims = JSON.parse(new TextDecoder().decode(fromB64u(parts[1]))) as EarClaims;
  if (claims.eat_profile !== EAR_PROFILE) throw new Error('unexpected profile');
  if (claims.exp !== undefined && nowS >= claims.exp) throw new Error('expired');
  return claims;
}
