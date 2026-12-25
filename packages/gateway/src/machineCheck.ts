// X402-check: the check a paying caller asks for. Input is either a model id r0 lists (NEAR AI, Chutes, Tinfoil; r0
// fetches the report itself, on the caller's nonce or a fresh random one) or raw evidence the caller fetched with its
// own nonce. r0 never fetches a URL the caller sends: the only outgoing requests are the provider report through r0's
// own upstream, Intel's collateral service, AMD's key service (paths of the fixed form KDS_PATH allows) and NVIDIA's
// GPU check service. Everything those answered is recorded into the result, so it can be repeated offline.
import type { EngineBlock } from '../../attest/src/enginePolicy.ts';
import { verifyNearReport } from '../../attest/src/near.ts';
import { pccsFetcher, perPlatform, type CollateralFetcher } from '../../attest/src/dcap.ts';
import { verifyNrasResponse, freshNrasKeys, nrasRefusalFor, nrasKeysAnswer, nrasAnswer, nrasNotChecked } from '../../attest/src/nvidia.ts';
import { verifyMockReport, verifyMockEhbpReport } from '../../attest/src/mock.ts';
import { recorder, type Evidence } from '../../attest/src/evidence.ts';
import { newNonce } from '../../attest/src/near.ts';
import { buildMachineCheck, signMachineCheck, type MachineCheck, type SignedMachineCheck } from '../../attest/src/machineCheck.ts';
import type { VerificationResult } from '../../attest/src/types.ts';
import type { Upstream } from './upstream/types.ts';
import type { KdsFetcher } from './amdKds.ts';
import { NRAS_URL, NRAS_JWKS } from './fullCheck.ts';

export const MAX_EVIDENCE_BYTES = 1_000_000;
const HEX64 = /^[0-9a-f]{64}$/;

export type CheckInput =
  | { mode: 'model'; model: string; nonce?: string }
  | { mode: 'evidence'; model: string; nonce: string; report: unknown };

/** Reads the caller's body. Returns a plain reason for anything r0 will not check (nothing is charged for those). */
export function parseCheckInput(body: Uint8Array, known: (model: string) => boolean, demo = false): CheckInput | string {
  if (body.length > MAX_EVIDENCE_BYTES) return `the request is larger than ${MAX_EVIDENCE_BYTES} bytes`;
  let x: any;
  try { x = JSON.parse(new TextDecoder().decode(body)); } catch { return 'send JSON: {"model": "<id>"} or {"model": "<id>", "nonce": "<64 hex>", "report": {...}}'; }
  if (!x || typeof x !== 'object' || Array.isArray(x)) return 'send a JSON object';
  const extra = Object.keys(x).filter((k) => !['model', 'nonce', 'report', 'evidence'].includes(k));
  if (extra.length) return `unknown field: ${extra[0].slice(0, 40)} (r0 takes model, nonce and report only; it never fetches a URL you send)`;
  if (typeof x.model !== 'string' || !x.model || x.model.length > 200) return 'model: the model id is missing';
  if (x.nonce !== undefined && (typeof x.nonce !== 'string' || !HEX64.test(x.nonce.toLowerCase()))) return 'nonce: 64 hex characters (32 bytes) you chose';
  const nonce = typeof x.nonce === 'string' ? x.nonce.toLowerCase() : undefined;
  // An r0 evidence file (r0-attestation-evidence) is accepted as well: its report and nonce are checked again.
  const ev = x.evidence;
  const report = x.report ?? (ev && ev.kind === 'r0-attestation-evidence' ? ev.report : ev);
  if (report === undefined) {
    if (!known(x.model)) return `model: r0 does not list "${x.model.slice(0, 80)}" (GET https://app.r0.computer/api/config lists the models r0 checks)`;
    return { mode: 'model', model: x.model, ...(nonce ? { nonce } : {}) };
  }
  const n = nonce ?? (ev?.kind === 'r0-attestation-evidence' && typeof ev.nonce === 'string' ? ev.nonce.toLowerCase() : undefined);
  if (!n || !HEX64.test(n)) return 'nonce: the 64 hex characters you sent to the provider with this report';
  if (!report || typeof report !== 'object' || Array.isArray(report)) return 'report: the provider\'s attestation report as JSON';
  if ((report as any).mock && !demo) return 'report: a simulated (demo) report is not checked here';
  return { mode: 'evidence', model: x.model, nonce: n, report };
}

export interface CheckDeps {
  upstream: Pick<Upstream, 'report' | 'models'>;
  engineBlocks: () => EngineBlock[];
  amdKds: KdsFetcher;
  fetchImpl?: typeof fetch;
  fetchCollateral?: CollateralFetcher;
  nrasApiKey?: () => string | undefined;
  /** seconds; tests with recorded reports */
  nowS?: () => number;
  build: string;
  secret: () => string;
}

/** A check that could not run (provider or a vendor service did not answer). Nothing is charged for it. */
export class CheckNotRun extends Error { constructor(msg: string, public status = 502) { super(msg); } }

export async function runMachineCheck(input: CheckInput, d: CheckDeps): Promise<SignedMachineCheck> {
  const f = d.fetchImpl ?? fetch;
  const nonceFrom = input.nonce ? 'caller' as const : 'r0' as const;
  const nonce = input.nonce ?? newNonce();
  let data: any;
  if (input.mode === 'model') {
    const rep = await d.upstream.report(input.model, nonce).catch(() => undefined);
    if (!rep || rep.status !== 200) throw new CheckNotRun(`the provider did not hand out its report just now${rep ? ` (status ${rep.status})` : ''}; nothing was charged, try again in a minute`);
    try { data = JSON.parse(new TextDecoder().decode(rep.body)); } catch { throw new CheckNotRun('the provider sent a report that is not JSON; nothing was charged'); }
  } else data = input.report;
  const model = input.model;
  const provider = (input.mode === 'model' ? d.upstream.models().find((m) => m.id === model)?.provider : undefined)
    ?? (typeof data?.document === 'string' ? 'tinfoil' : data?.provider === 'chutes' ? 'chutes' : data?.mock ? 'r0-demo' : 'near-ai');
  const blocks = d.engineBlocks();
  const nowS = d.nowS?.();
  const capturedAt = new Date(nowS !== undefined ? nowS * 1000 : Date.now()).toISOString();
  const ev = (format: Evidence['format'], extra: Partial<Evidence> = {}): Evidence => ({ v: 1, kind: 'r0-attestation-evidence', format, provider, model, nonce, capturedAt, report: data, ...extra });
  let v: VerificationResult, evidence: Evidence;
  if (data?.mock) {
    v = data.kind === 'ehbp' ? verifyMockEhbpReport(data, nonce, model) : verifyMockReport(data, nonce, model);
    evidence = ev(data.kind === 'ehbp' ? 'mock-ehbp' : 'mock');
  } else if (typeof data?.document === 'string') {
    const { verifyTinfoilDocument } = await import('../../attest/src/tinfoil.ts');
    v = await verifyTinfoilDocument(data, nonce, model, new Date(capturedAt));
    evidence = ev('tinfoil');
  } else {
    const key = () => d.nrasApiKey?.();
    const rec = recorder(perPlatform(d.fetchCollateral ?? pccsFetcher()), {
      fetch: async (payload) => {
        const k = key();
        const auth = k ? { headers: { authorization: `Bearer ${k}` } } : undefined;
        const keys = (x: Response) => { const e = nrasRefusalFor(x.status, !!k); if (e) throw e; return x.json().then((b) => nrasKeysAnswer(x.status, b)); };
        const [r, j] = await Promise.all([f(NRAS_URL, { method: 'POST', headers: { 'content-type': 'application/json', ...(auth?.headers ?? {}) }, body: payload }), f(NRAS_JWKS, auth)]);
        const refused = nrasRefusalFor(r.status, !!k);
        if (refused) throw refused;
        const response = nrasAnswer(r.status, await r.json().catch(() => undefined));
        return { response, jwks: await freshNrasKeys(response, await keys(j), () => f(NRAS_JWKS, auth).then(keys)) };
      },
      verify: (response, jwks, n) => verifyNrasResponse(response, jwks, n, nowS),
    }, d.amdKds);
    v = await verifyNearReport(data, { nonce, model, engineBlocks: blocks, fetchCollateral: rec.fetchCollateral, verifyGpu: rec.verifyGpu, fetchAmd: rec.fetchAmd, ...(nowS !== undefined ? { now: nowS } : {}) });
    // NVIDIA refused r0: the GPUs were not checked, and a replay could not show why. Not a result to sell.
    if (nrasNotChecked(v)) throw new CheckNotRun("NVIDIA's GPU check service refused r0 just now, so the GPUs could not be checked; nothing was charged", 503);
    evidence = ev('near', rec.captured());
  }
  const c: MachineCheck = buildMachineCheck({ ...v, checks: v.checks.map((x) => ({ ...x, by: x.by.replace(/your browser/g, "r0's server") })) }, { mode: input.mode, nonceFrom, evidence, engineBlocks: blocks, build: d.build, checkedAt: capturedAt });
  return signMachineCheck(c, d.secret());
}
