// The gateway's own run of the full enclave check, the same code the browser and the CLI run: Intel quote and its
// chain to Intel's root, nonce, key binding, boot log, containers, NVIDIA GPU evidence via NRAS, engine policy.
// Used by the status watch and by model listing (a model is offered only if this check does not fail).
import type { EngineBlock } from '../../attest/src/enginePolicy.ts';
import { verifyNearReport } from '../../attest/src/near.ts';
import { pccsFetcher } from '../../attest/src/dcap.ts';
import { verifyNrasResponse, freshNrasKeys } from '../../attest/src/nvidia.ts';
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
      verifyGpu: async (payload, n) => {
        const [r, k] = await Promise.all([f(NRAS_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload }), f(NRAS_JWKS)]);
        const resp = await r.json();
            return verifyNrasResponse(resp, await freshNrasKeys(resp, await k.json(), () => f(NRAS_JWKS).then((x) => x.json())), n);
      },
    });
  };
}
