// Offline verifier for a delivery made by worker.ts: does the delivered work come, unchanged, from an attested model
// enclave that was asked exactly the posted task? It never trusts r0: the enclave key comes from the hardware evidence,
// replayed up to the Intel, AMD and NVIDIA roots built into r0's verifier; r0's receipt is only reported.
import { validEvidence, type Evidence } from '../../../packages/attest/src/evidence.ts';
import { verifyNearReport } from '../../../packages/attest/src/near.ts';
import { verifyNrasResponse } from '../../../packages/attest/src/nvidia.ts';
import { b64decode, b64encode } from '../../../packages/attest/src/bytes.ts';
import { E2eeSseDecoder } from '../../../packages/attest/src/e2ee.ts';
import type { VerificationResult } from '../../../packages/attest/src/types.ts';
import { openRequest, receiptHashOf, sha256Hex0x, sha256, bytesToHex, hexToBytes, enc, dec, ed25519, unb64, taskText, REQUEST_FIELDS, type EnclaveProof } from './proof.ts';

export interface AzzleReceipt { schemaVersion: 'azzle-receipt-v2'; taskId: string; worker: string; completedAt: string; artifacts: { type: string; hash: string; uri?: string; mimeType?: string }[]; receiptHash: string; [k: string]: unknown }
export interface Delivery { receipt: AzzleReceipt; work: Uint8Array; proof: Uint8Array }
export interface VerifyOptions {
  /** the task exactly as posted (without the task id and worker lines the worker adds) */
  task: string;
  /** the workHash submitted on chain: must equal the receipt hash */
  hash?: string;
  /** refuse unless the model name is proven by the enclave's measured or signed configuration */
  requireMeasuredModel?: boolean;
}
export interface Step { id: string; ok: boolean; info?: true; detail: string }
export interface Result {
  valid: boolean; steps: Step[]; receiptHash: string;
  model?: string; modelMeasured: boolean; enclaveKey?: string; statedAt?: string;
  attestation?: Pick<VerificationResult, 'state' | 'provider' | 'model' | 'verifiedAt' | 'summary'>;
}

/** replayEvidence (packages/attest/src/evidence.ts) for NEAR evidence, judged as at capture time, with one addition:
 *  the deployed compose files the weights check reads come from `files` (SHA-256 hex -> base64). The check accepts a
 *  file only when its SHA-256 is the one the enclave signed in its deploy log, so these files need no trust. `fetch`
 *  (worker only) gets a missing file and records it. */
export async function replayNear(e: Evidence, files: Record<string, string> = {}, fetch?: (repo: string, commit: string, file: string) => Promise<Uint8Array>): Promise<VerificationResult> {
  if (!validEvidence(e) || e.format !== 'near') throw new Error('not NEAR attestation evidence');
  const nowS = Math.floor(Date.parse(e.capturedAt) / 1000);
  return verifyNearReport(e.report, {
    nonce: e.nonce, model: e.model, now: nowS,
    fetchCollateral: async (q) => { const c = e.collateral?.[bytesToHex(sha256(q))]; if (c === undefined) throw new Error('no collateral recorded for this quote'); return c; },
    fetchAmd: async (path) => { const x = e.amd?.[path]; if (typeof x !== 'string') throw new Error('no AMD key service file recorded for this report'); return b64decode(x); },
    verifyGpu: e.nras ? (_p, n) => verifyNrasResponse(e.nras!.response, e.nras!.jwks as any, n, nowS) : undefined,
    fetchComposeFile: async (repo, commit, file, sha) => {
      const kept = sha ? files[sha.toLowerCase()] : undefined;
      if (kept) return b64decode(kept);
      if (!fetch) throw new Error('compose file not in the proof');
      const b = await fetch(repo, commit, file);
      files[bytesToHex(sha256(b))] = b64encode(b);
      return b;
    },
  });
}

const ADDR = /^0x[0-9a-fA-F]{40}$/, H32 = /^0x[0-9a-fA-F]{64}$/;

export async function verifyDelivery(d: Delivery, o: VerifyOptions): Promise<Result> {
  const steps: Step[] = [];
  const step = (id: string, ok: boolean, detail: string) => { steps.push({ id, ok, detail }); return ok; };
  const info = (id: string, detail: string) => steps.push({ id, ok: true, info: true, detail });
  const r = d.receipt;
  const rh = receiptHashOf(r as any);
  const done = (extra: Partial<Result> = {}): Result => ({ valid: false, steps, receiptHash: rh, modelMeasured: false, ...extra });

  // 1. The Azzle receipt: its hash, the hash posted on chain, and the two artifacts.
  if (!step('receipt', r?.schemaVersion === 'azzle-receipt-v2' && typeof r.taskId === 'string' && ADDR.test(r.worker ?? '') && Array.isArray(r.artifacts) && r.receiptHash === rh,
    r?.receiptHash === rh ? `azzle-receipt-v2, receiptHash ${rh} (keccak256 of canonical JSON, keys sorted at every level)` : `receiptHash ${r?.receiptHash} is not the hash of the receipt (${rh})`)) return done();
  if (o.hash !== undefined && !step('hash', o.hash.toLowerCase() === rh.toLowerCase(), o.hash.toLowerCase() === rh.toLowerCase() ? 'the submitted workHash is this receipt' : `the submitted workHash ${o.hash} is not this receipt (${rh})`)) return done();
  const workHash = sha256Hex0x(d.work), proofHash = sha256Hex0x(d.proof);
  const arts = r.artifacts.filter((a) => H32.test(a?.hash ?? ''));
  if (!step('artifacts', arts.some((a) => a.hash.toLowerCase() === workHash) && arts.some((a) => a.hash.toLowerCase() === proofHash),
    'the receipt lists the SHA-256 of the work and of the proof')) return done();

  // 2. The proof names the same task and worker.
  let p: EnclaveProof;
  try { p = JSON.parse(dec.decode(d.proof)); } catch { step('proof', false, 'the proof is not JSON'); return done(); }
  if (!step('proof', p?.kind === 'r0-azzle-proof' && p.v === 1 && p.taskId === r.taskId && String(p.worker).toLowerCase() === r.worker.toLowerCase() && typeof p.model === 'string'
    && typeof p.request === 'string' && typeof p.reply === 'string' && !!p.enclaveSig && !!p.opening,
    p?.taskId === r.taskId ? 'r0-azzle-proof v1 for this task and worker' : 'the proof is for another task or worker, or incomplete')) return done();

  // 3. Hardware evidence, replayed offline. The enclave key is taken from here and nowhere else.
  if (!step('evidence', validEvidence(p.evidence) && p.evidence.format === 'near' && p.evidence.model === p.model,
    p.evidence?.format === 'near' ? `NEAR attestation evidence for ${p.model}, captured ${p.evidence.capturedAt}` : `evidence of format "${p.evidence?.format}" is not accepted (only real NEAR hardware evidence)`)) return done();
  let v: VerificationResult;
  try { v = await replayNear(p.evidence, p.composeFiles && typeof p.composeFiles === 'object' ? { ...p.composeFiles } : {}); } catch (e: any) { step('attestation', false, `replay failed: ${e?.message ?? e}`); return done(); }
  const fails = v.checks.filter((c) => c.status === 'fail');
  const key = v.identity?.e2eeKey?.toLowerCase();
  const attestation = { state: v.state, provider: v.provider, model: v.model, verifiedAt: v.verifiedAt, summary: v.summary };
  if (!step('attestation', (v.state === 'verified' || v.state === 'degraded') && !fails.length && !!key && /^[0-9a-f]{64}$/.test(key) && v.model === p.model,
    fails.length ? `failed: ${fails.map((c) => `${c.label}: ${c.detail}`).join('; ')}` : !key ? 'the evidence binds no enclave key' : `${v.state}: Intel/AMD and NVIDIA checks replayed offline; enclave key ${key}`)) return done({ attestation });
  for (const c of v.checks.filter((c) => c.status === 'warn')) info('attestation-warning', `${c.label}: ${c.detail}`);
  const weights = v.checks.find((c) => c.id === 'weights');
  const measured = weights?.status === 'pass';
  info('model', measured ? `model name measured: ${weights!.detail}` : `model name ${p.model} is named by the operator, not proven by measured configuration${weights?.detail ? ` (${weights.detail})` : ''}`);
  if (o.requireMeasuredModel && !step('model-measured', measured, measured ? 'required and proven' : 'required, but the model name is not proven')) return done({ attestation, enclaveKey: key });

  const ex = checkExchange(key!, p, r, o.task, d.work, steps);
  if (!ex) return done({ attestation, enclaveKey: key });
  const { req, rep, statedAt } = ex;
  const gapMin = Math.round(Math.abs(Date.parse(p.evidence.capturedAt) - Date.parse(statedAt)) / 60000);
  info('evidence-time', `the evidence was captured ${p.evidence.capturedAt}, ${gapMin} min from the request's stated time; it is judged as at capture (a later revocation is not applied)${gapMin > 60 ? '. More than an hour apart: the worker chose old evidence' : ''}`);

  // 7. r0's receipt: reported only. The result above does not depend on it.
  const rc: any = (p.r0Receipt as any)?.core;
  if (!p.r0Receipt) info('r0-receipt', 'no r0 receipt in the proof (not needed)');
  else info('r0-receipt', rc && rc.model === p.model && rc.requestHash === bytesToHex(sha256(req)) && rc.responseHash === bytesToHex(sha256(rep)) && String(rc.e2eeKey).toLowerCase() === key
    ? `r0 receipt ${(p.r0Receipt as any).receiptHash ?? ''} names the same model, enclave key, request and reply hashes (r0's signature is not checked here and is never a reason to accept)`
    : 'r0 receipt present but does not match this proof (ignored)');
  return { valid: true, steps, receiptHash: rh, model: p.model, modelMeasured: measured, enclaveKey: key, statedAt, attestation };
}

/** Steps 4-6 for one proof, given the enclave key the hardware evidence vouches for: the enclave signed exactly these
 *  request and reply bytes; the request opens with the opening and is exactly the posted task as one user message; the
 *  reply opens with the same secret, is complete, ends with "stop" and is exactly the delivered work. Exported for tests. */
export function checkExchange(key: string, p: EnclaveProof, r: AzzleReceipt, task: string, work: Uint8Array, steps: Step[]): { req: Uint8Array; rep: Uint8Array; statedAt: string } | undefined {
  const step = (id: string, ok: boolean, detail: string) => { steps.push({ id, ok, detail }); return ok; };
  const info = (id: string, detail: string) => steps.push({ id, ok: true, info: true, detail });
  key = key.toLowerCase();
  // 4. The enclave signed exactly these request and reply bytes.
  const req = unb64(p.request), rep = unb64(p.reply);
  const text = `${p.model}:${bytesToHex(sha256(req))}:${bytesToHex(sha256(rep))}`;
  let sigOk = false;
  try { sigOk = String(p.enclaveSig.signing_key).toLowerCase() === key && ed25519.verify(hexToBytes(p.enclaveSig.signature), enc.encode(text), hexToBytes(key)); } catch { sigOk = false; }
  if (!step('signature', sigOk, sigOk ? `the attested enclave key signed ${text.slice(0, 60)}…` : String(p.enclaveSig.signing_key).toLowerCase() !== key ? 'the signature is not by the attested enclave key' : 'the enclave signature does not cover these request and reply bytes')) return undefined;

  // 5. The request: opens with the opening, and holds exactly the posted task as one user message.
  let opened: ReturnType<typeof openRequest>;
  try { opened = openRequest(key, req, p.opening); } catch (e: any) { step('request', false, e?.message ?? String(e)); return undefined; }
  const inner = opened.inner, want = taskText(r.taskId, r.worker, task);
  const extra = Object.keys(inner ?? {}).filter((k) => !(REQUEST_FIELDS as readonly string[]).includes(k));
  const msgs = inner?.messages;
  const oneUser = Array.isArray(msgs) && msgs.length === 1 && msgs[0]?.role === 'user' && Object.keys(msgs[0]).length === 2 && typeof msgs[0].content === 'string';
  const why = extra.length ? `the request has other fields: ${extra.join(', ')}` : opened.outerModel !== p.model || inner.model !== p.model ? 'the request names another model'
    : inner.stream !== true ? 'not a streamed request' : (inner.reasoning_effort !== undefined && !['none', 'low', 'medium', 'high'].includes(inner.reasoning_effort)) ? 'unexpected reasoning_effort'
    : (inner.max_tokens !== undefined && !(Number.isInteger(inner.max_tokens) && inner.max_tokens > 0)) ? 'unexpected max_tokens'
    : !oneUser ? 'the request is not exactly one user message (no system message, no earlier turns)' : msgs[0].content !== want ? 'the message is not the posted task with this task id and worker' : '';
  if (!step('request', !why, why || 'the opened request is exactly the posted task, as one user message, with this task id and worker')) return undefined;
  const statedAt = new Date(opened.statedAt * 1000).toISOString();
  info('time', `the request states ${statedAt} (written by the worker; the provider refuses requests far from its clock, which this check does not prove)`);

  // 6. The reply: opens with the same secret, is complete, ends with "stop", and is exactly the delivered work.
  let answer = '', finish: string | undefined, complete = false;
  try {
    const dcd = new E2eeSseDecoder(opened.session);
    for (const j of dcd.push(dec.decode(rep) + '\n\n')) {
      const ch = j?.choices?.[0];
      if (typeof ch?.delta?.content === 'string') answer += ch.delta.content;
      if (ch?.delta?.tool_calls) throw new Error('the reply holds tool calls');
      if (ch?.finish_reason) finish = ch.finish_reason;
    }
    complete = dcd.done;
  } catch (e: any) { step('reply', false, `the reply does not open: ${e?.message ?? e}`); return undefined; }
  const same = enc.encode(answer).length === work.length && answer === dec.decode(work);
  if (!step('reply', complete && finish === 'stop' && same, !complete ? 'the reply stream is incomplete' : finish !== 'stop' ? `the reply ended with "${finish}", not "stop"` : !same ? 'the delivered work is not the enclave\'s reply' : 'the reply opens, ends with "stop", and is exactly the delivered work')) return undefined;

  return { req, rep, statedAt };
}

// ---------- Azzle's off-chain VerifierAdapter shape ----------
export interface AcceptanceCriteria { task: string; files: { work: Uint8Array; proof: Uint8Array }; hash?: string; requireMeasuredModel?: boolean }
export interface VerificationResultAzzle { valid: boolean; confidence: number; evidenceHash: string; notes?: string }
export interface VerifierAdapter { domain: string; evaluate(receipt: AzzleReceipt, criteria: AcceptanceCriteria): Promise<VerificationResultAzzle> }

/** valid = the work is the unchanged reply of an attested enclave to exactly the posted task. It says nothing about
 *  the quality of the work. evidenceHash = SHA-256 of the proof file. */
export const r0EnclaveVerifier: VerifierAdapter = {
  domain: 'ai.tee-inference',
  async evaluate(receipt, c) {
    const res = await verifyDelivery({ receipt, work: c.files.work, proof: c.files.proof }, { task: c.task, hash: c.hash, requireMeasuredModel: c.requireMeasuredModel });
    const bad = res.steps.find((s) => !s.ok);
    return { valid: res.valid, confidence: res.valid ? 1 : 0, evidenceHash: sha256Hex0x(c.files.proof), notes: bad ? `${bad.id}: ${bad.detail}` : `model ${res.model} (${res.modelMeasured ? 'measured' : 'named by the operator'}); quality not assessed` };
  },
};
