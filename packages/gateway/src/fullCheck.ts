// The gateway's own run of the full enclave check, the same code the browser and the CLI run: Intel quote and its
// chain to Intel's root, nonce, key binding, boot log, containers, NVIDIA GPU evidence via NRAS, engine policy.
// Used by the status watch and by model listing (a model is offered only if this check does not fail).
import type { EngineBlock } from '../../attest/src/enginePolicy.ts';
import { verifyNearReport } from '../../attest/src/near.ts';
import { pccsFetcher } from '../../attest/src/dcap.ts';
import { verifyNrasResponse, freshNrasKeys, nrasRefusalFor, nrasKeysAnswer } from '../../attest/src/nvidia.ts';
import { verifyMockReport, verifyMockEhbpReport } from '../../attest/src/mock.ts';
import type { VerificationResult } from '../../attest/src/types.ts';
import { kdsFetcher, type KdsFetcher } from './amdKds.ts';

export const NRAS_URL = 'https://nras.attestation.nvidia.com/v3/attest/gpu';
export const NRAS_JWKS = 'https://nras.attestation.nvidia.com/.well-known/jwks.json';

export interface FullCheckOptions {
  fetchImpl?: typeof fetch;
  engineBlocks?: () => EngineBlock[];
  verifyTinfoil?: (data: any, nonce: string) => Promise<VerificationResult>;
  /** AMD key service files for AMD SEV-SNP reports (default: straight from AMD, cached). */
  amdKds?: KdsFetcher;
  /** U-nraskey: NVIDIA's API key, read from the secrets at each check (none set today; never logged). */
  nrasApiKey?: () => string | undefined;
}

export type ReportVerifier = (body: Uint8Array, nonce: string, model: string) => Promise<VerificationResult>;

/** Verifies one attestation report body (any provider format r0 knows) the way the browser does. */
export function fullCheck(o: FullCheckOptions = {}): ReportVerifier {
  const amd = o.amdKds ?? kdsFetcher(o.fetchImpl ?? fetch);
  return async (body, nonce, model) => {
    const data = JSON.parse(new TextDecoder().decode(body));
    if (data?.mock) return data.kind === 'ehbp' ? verifyMockEhbpReport(data, nonce, data.model ?? model) : verifyMockReport(data, nonce, data.model ?? model);
    if (typeof data?.document === 'string') {
      const vt = o.verifyTinfoil ?? (async (d: any, n: string) => (await import('../../attest/src/tinfoil.ts')).verifyTinfoilDocument(d, n, model));
      return vt(data, nonce);
    }
    const f = o.fetchImpl ?? fetch;
    // P6b: a provider-level check (status page, "router") of a directly reached provider checks the probe model its
    // evidence names; model-level checks always pass the real model id, so an answer for another model still fails.
    if (model === 'router' && data?.provider === 'chutes' && typeof data.model === 'string') model = data.model;
    return verifyNearReport(data, {
      nonce, model, fetchCollateral: pccsFetcher(), engineBlocks: o.engineBlocks?.() ?? [], fetchAmd: amd,
      verifyGpu: directNras(f, o.nrasApiKey),
    });
  };
}

/** The gateway's own GPU check: posts the evidence to NVIDIA (with r0's API key when one is set) and verifies NVIDIA's
 *  signed answer. U-nraskey: a refusal (401/403) throws NVIDIA's reason, so the GPU check says "not checked yet"
 *  instead of a JSON error; the model stays listed and the app shows it as "Not checked yet". */
export function directNras(f: typeof fetch, nrasApiKey?: () => string | undefined) {
  return async (payload: string, n: string) => {
    const key = nrasApiKey?.();
    const headers: Record<string, string> = { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) };
    const auth = key ? { headers: { authorization: `Bearer ${key}` } } : undefined;
    const keys = (x: Response) => { const e = nrasRefusalFor(x.status, !!key); if (e) throw e; return x.json().then((b) => nrasKeysAnswer(x.status, b)); };
    const [r, k] = await Promise.all([f(NRAS_URL, { method: 'POST', headers, body: payload }), f(NRAS_JWKS, auth)]);
    const refused = nrasRefusalFor(r.status, !!key);
    if (refused) throw refused;
    const resp = await r.json();
    return verifyNrasResponse(resp, await freshNrasKeys(resp, await keys(k), () => f(NRAS_JWKS, auth).then(keys)), n);
  };
}
