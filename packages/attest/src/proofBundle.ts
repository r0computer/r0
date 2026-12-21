// Answer proof bundle: one file that carries everything needed to check one answer later, by anyone:
//   - the receipt (r0 + enclave signatures, the checks recorded before sending, optionally the conversation and salt),
//   - the attestation evidence the browser checked before sending (lib/evidence),
// and a check that the two belong together: same model and provider, same verification time, and the enclave
// measurement, quote and encryption key in the receipt are the ones the evidence proves.
import type { Receipt } from './receipt.ts';
import { validEvidence, replayEvidence, type Evidence, type ReplayOptions } from './evidence.ts';
import type { Check, VerificationResult } from './types.ts';

export interface ProofBundle { kind: 'r0-answer-proof'; v: 1; receipt: Receipt; evidence: Evidence }

export const BIND_LABEL = 'The evidence is the check this receipt was made from';

export function makeBundle(receipt: Receipt, evidence: Evidence): ProofBundle { return { kind: 'r0-answer-proof', v: 1, receipt, evidence }; }

export function isBundle(x: any): x is ProofBundle { return x?.kind === 'r0-answer-proof' && x.v === 1 && !!x.receipt?.core && validEvidence(x.evidence); }

/** Compares the receipt with what the evidence proves (pure; `v` is the evidence replayed). */
export function bindCheck(r: Receipt, e: Evidence, v: VerificationResult, by = 'your browser'): Check {
  const c = r.core, id = v.identity;
  const bad: string[] = [];
  if (c.model !== e.model) bad.push(`model ${c.model} vs ${e.model}`);
  if (c.provider !== e.provider) bad.push(`provider ${c.provider} vs ${e.provider}`);
  if (c.verifiedAt !== e.capturedAt) bad.push('verification time differs');
  if (!id) bad.push('the evidence does not verify, so it proves no enclave');
  else {
    if (id.measurement !== c.measurement) bad.push('enclave measurement differs');
    // Empty on both sides is fine (an enclave without a quote hash); empty on one side only is a mismatch.
    if ((c.quoteHash ?? '') !== (id.quoteHash ?? '')) bad.push('quote differs');
    if ((c.e2eeKey ?? '').toLowerCase() !== (id.e2eeKey ?? '').toLowerCase()) bad.push('encryption key differs');
  }
  return { id: 'bundle', label: BIND_LABEL, status: bad.length ? 'fail' : 'pass', detail: bad.length ? bad.join('; ') : `same model, enclave measurement, quote and encryption key; checked ${e.capturedAt}`, by };
}

/** Replays the evidence (offline unless opts fetch fresh collateral) and binds it to the receipt. Receipt signature
 *  checks are run separately by the caller (verifyReceipt), so this works with or without network. */
export async function checkBundleEvidence(b: ProofBundle, opts: ReplayOptions = {}, by = 'your browser'): Promise<{ attestation: VerificationResult; bind: Check }> {
  const attestation = await replayEvidence(b.evidence, opts);
  return { attestation, bind: bindCheck(b.receipt, b.evidence, attestation, by) };
}
