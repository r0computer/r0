// Attestation evidence: everything a verification looked at, kept so the same check can be run again later, offline,
// by anyone, without asking r0 or the provider. Recorded while verifying: the provider's report as received, the
// Intel collateral used for each quote (keyed by the quote's sha256), and NVIDIA's signed GPU result with the keys
// it was checked against. Replaying with fresh Intel collateral (straight from Intel) applies revocations published
// after the answer.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, b64encode, b64decode } from './bytes.ts';
import type { CollateralFetcher } from './dcap.ts';
import type { GpuVerifier, NearVerifyOptions } from './near.ts';
import type { EngineBlock } from './enginePolicy.ts';
import type { VerificationResult } from './types.ts';

export type EvidenceFormat = 'near' | 'tinfoil' | 'mock' | 'mock-ehbp';
export interface Evidence {
  v: 1;
  kind: 'r0-attestation-evidence';
  format: EvidenceFormat;
  provider: string;
  model: string;
  nonce: string;            // the random nonce this device chose; the report must contain it
  capturedAt: string;       // when the report was checked (ISO)
  report: unknown;          // provider report exactly as received
  collateral?: Record<string, unknown>;              // sha256(quote) hex -> Intel collateral used
  nras?: { response: unknown; jwks: unknown };       // NVIDIA's signed GPU verdict and the keys it was checked with
  amd?: Record<string, string>;                      // AMD key service path -> file (base64): VCEK, cert chain, CRL
}

/** Wraps the collateral fetcher and GPU verifier of a NEAR check so that what they returned is kept. */
export function recorder(fetchCollateral: CollateralFetcher, gpu?: { fetch: (payload: string, nonce: string) => Promise<{ response: unknown; jwks: unknown }>; verify: (response: any, jwks: any, nonce: string) => ReturnType<GpuVerifier> }, fetchAmd?: (path: string) => Promise<Uint8Array>) {
  const collateral: Record<string, unknown> = {};
  const amd: Record<string, string> = {};
  const fa = fetchAmd && (async (path: string) => { const b = await fetchAmd(path); amd[path] = b64encode(b); return b; });
  let nras: Evidence['nras'];
  const fc: CollateralFetcher = async (q) => { const c = await fetchCollateral(q); collateral[bytesToHex(sha256(q))] = c; return c; };
  const vg: GpuVerifier | undefined = gpu && (async (payload, n) => { const r = await gpu.fetch(payload, n); nras = r; return gpu.verify(r.response, r.jwks, n); });
  return { fetchCollateral: fc, verifyGpu: vg, fetchAmd: fa, captured: () => ({ collateral, nras, ...(Object.keys(amd).length ? { amd } : {}) }) };
}

export function validEvidence(x: any): x is Evidence {
  return !!x && x.kind === 'r0-attestation-evidence' && x.v === 1 && ['near', 'tinfoil', 'mock', 'mock-ehbp'].includes(x.format)
    && typeof x.provider === 'string' && typeof x.model === 'string' && /^[0-9a-f]{64}$/i.test(x.nonce ?? '')
    && typeof x.capturedAt === 'string' && Number.isFinite(Date.parse(x.capturedAt)) && x.report !== undefined;
}

export interface ReplayOptions {
  /** Fresh AMD key service files instead of the recorded ones (a newer CRL applies later revocations). */
  fetchAmd?: (path: string) => Promise<Uint8Array>;
  /** 'captured' (default): judge as at the time of the answer. 'now': judge today (expired collateral then fails). */
  at?: 'captured' | 'now';
  /** Fresh collateral (e.g. straight from Intel PCS) instead of the recorded one: applies later revocations. */
  fetchCollateral?: CollateralFetcher;
  engineBlocks?: EngineBlock[];
  nowMs?: number;
}

/** Runs the same verification again on recorded evidence. No network unless opts.fetchCollateral uses it. */
export async function replayEvidence(e: Evidence, opts: ReplayOptions = {}): Promise<VerificationResult> {
  if (!validEvidence(e)) throw new Error('not an r0 attestation evidence file');
  const atMs = opts.at === 'now' ? (opts.nowMs ?? Date.now()) : Date.parse(e.capturedAt);
  const nowS = Math.floor(atMs / 1000);
  if (e.format === 'near') {
    const { verifyNearReport } = await import('./near.ts');
    const { verifyNrasResponse } = await import('./nvidia.ts');
    const recorded: CollateralFetcher = async (q) => {
      const c = e.collateral?.[bytesToHex(sha256(q))];
      if (c === undefined) throw new Error('no collateral recorded for this quote');
      return c;
    };
    const o: NearVerifyOptions = {
      nonce: e.nonce, model: e.model, now: nowS, engineBlocks: opts.engineBlocks,
      fetchCollateral: opts.fetchCollateral ?? recorded,
      fetchAmd: opts.fetchAmd ?? (async (path) => { const x = e.amd?.[path]; if (typeof x !== 'string') throw new Error('no AMD key service file recorded for this report'); return b64decode(x); }),
      // NVIDIA's signed result is a short-lived statement made at the time of the answer, so it is always checked as of then.
      verifyGpu: e.nras ? (_p, n) => verifyNrasResponse(e.nras!.response, e.nras!.jwks as any, n, Math.floor(Date.parse(e.capturedAt) / 1000)) : undefined,
    };
    return verifyNearReport(e.report, o);
  }
  if (e.format === 'tinfoil') {
    const { verifyTinfoilDocument } = await import('./tinfoil.ts');
    return verifyTinfoilDocument(e.report as any, e.nonce, e.model, new Date(atMs));
  }
  const { verifyMockReport, verifyMockEhbpReport } = await import('./mock.ts');
  return e.format === 'mock-ehbp' ? verifyMockEhbpReport(e.report as any, e.nonce, e.model) : verifyMockReport(e.report as any, e.nonce, e.model);
}
