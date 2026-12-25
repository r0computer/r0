// Worker side: checks the model's enclave, sends the task alone (one user message, nothing else) end-to-end encrypted
// through r0's relay, and writes a delivery folder: the work, the proof (evidence, exact request and reply bytes, the
// enclave's signature, the opening, r0's receipt without content) and an azzle-receipt-v2 over both.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { config, relayOpts, verifyEnclave, verifyKeyLog, DEFAULT_API, type Options } from '../../../packages/cli/src/sdk.ts';
import { ohttpFetch, ohttpJson, collect, creditsFor } from '../../../packages/attest/src/client.ts';
import { PadStripper, PAD_HEADER } from '../../../packages/attest/src/ssePad.ts';
import { E2eeSseDecoder } from '../../../packages/attest/src/e2ee.ts';
import { makeReceipt } from '../../../packages/attest/src/makeReceipt.ts';
import { prepareToken } from '../../../packages/attest/src/credits.ts';
import { b64url, b64urlDecode, concat, bytesToHex } from '../../../packages/attest/src/bytes.ts';
import { sha256 } from '@noble/hashes/sha2.js';
import { sealRequest, taskText, receiptHashOf, sha256Hex0x, b64, enc, dec, type EnclaveProof } from './proof.ts';
import { replayNear, hardwareProblems, verifyDelivery, type AzzleReceipt } from './verify.ts';

export interface DeliverOptions extends Options {
  taskId: string; worker: string; task: string; model?: string; maxTokens?: number; effort?: 'none' | 'low';
  /** blind tokens for the request (default: r0's public free tier) */
  tokens?: (n: number) => Promise<string[]>;
}
export interface Delivery { receipt: AzzleReceipt; work: string; proof: EnclaveProof }

async function freeTokens(o: Options, issuerKey: string, n: number): Promise<string[]> {
  const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(b64urlDecode(issuerKey))));
  const r = await (o.fetchImpl ?? fetch)((o.api ?? DEFAULT_API) + '/credits/free', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requests: pend.map((t) => b64url(t.request)) }) });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`no free credits: ${j.error ?? r.status}`);
  return Promise.all(pend.map((t, i) => t.finalize(b64urlDecode(j.responses[i]))));
}

export async function deliver(o: DeliverOptions): Promise<Delivery> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(o.worker)) throw new Error('worker must be a 0x address');
  if (!o.taskId || /\s/.test(o.taskId)) throw new Error('task id must be one word, e.g. v2:nano:12');
  const c = await config(o);
  const m = (c.models ?? []).find((x: any) => x.id === (o.model ?? 'Qwen/Qwen3.6-35B-A3B-FP8'));
  if (!m) throw new Error(`model not offered: ${o.model}`);
  if (m.e2ee !== undefined && m.e2ee !== 'near-v4') throw new Error(`${m.id} is not a NEAR model (this example handles NEAR E2EE v4 only)`);
  const kl = await verifyKeyLog({ ...o, config: c });
  const v = await verifyEnclave({ ...o, model: m.id });
  if (!kl.ok || v.state === 'failed' || !v.identity?.e2eeKey || !v.evidence || v.evidence.format !== 'near') throw new Error(`the enclave check did not pass, nothing was sent: ${v.summary}`);
  const key = v.identity.e2eeKey;
  // The compose files that name the served weights, kept in the proof so the verifier can prove the model offline.
  const composeFiles: Record<string, string> = {};
  const ro0 = relayOpts(o, c);
  const again = await replayNear(v.evidence, composeFiles, async (repo, commit, file) => {
    const r = await ohttpJson<{ data?: string }>(ro0, 'POST', '/attest/compose-file', { repo, commit, file });
    if (r.status !== 200 || typeof r.data?.data !== 'string') throw new Error(`compose file: ${r.status}`);
    return b64urlDecode(r.data.data);
  });
  if (again.state === 'failed' || again.identity?.e2eeKey?.toLowerCase() !== key.toLowerCase()) throw new Error('the recorded evidence does not replay to the same enclave key; nothing was sent');
  // AZZLE-gpu: a delivery Azzle's verifier would refuse is not worth the credits. Stop before sending.
  const hw = hardwareProblems(again, v.evidence);
  if (hw.cpu || hw.gpu) throw new Error(`the recorded evidence would not make a valid delivery (${[hw.cpu, hw.gpu].filter(Boolean).join('; ')}); nothing was sent. Try again later or pick another model.`);
  const content = taskText(o.taskId, o.worker, o.task);
  const payload = { model: m.id, messages: [{ role: 'user', content }], stream: true as const, max_tokens: Math.min(o.maxTokens ?? m.maxOutput, m.maxOutput), ...(o.effort && m.quick ? { reasoning_effort: o.effort } : {}) };
  const sealed = sealRequest(key, payload);
  const n = creditsFor(m.credits ?? 1, sealed.bytes.length, m.creditsPer64k);
  const credits = o.tokens ? await o.tokens(n) : await freeTokens(o, c.issuerKey, n);
  const ro = relayOpts(o, c);
  const res = await ohttpFetch(ro, 'POST', '/v1/chat', [['x-r0-model', m.id], ['x-r0-credits', credits.join(',')], [PAD_HEADER, '1'], ...Object.entries(sealed.headers)], sealed.bytes, false);
  if (res.status !== 200) throw new Error(`r0 answered ${res.status}: ${dec.decode(await collect(res.body)).slice(0, 200)}`);
  // The gateway pads the stream (to hide its length from the relay); the padding is removed, so the bytes kept are
  // exactly the enclave's, the bytes its signature covers.
  const strip = new PadStripper(), d = new E2eeSseDecoder(sealed.session), parts: Uint8Array[] = [];
  let answer = '', finish: string | undefined;
  const td = new TextDecoder();
  const take = (b: Uint8Array) => { parts.push(b); for (const j of d.push(td.decode(b, { stream: true }))) { const ch = j?.choices?.[0]; if (typeof ch?.delta?.content === 'string') answer += ch.delta.content; if (ch?.finish_reason) finish = ch.finish_reason; } };
  for await (const raw of res.body) take(strip.push(raw));
  take(strip.end());
  if (!d.done) throw new Error('the reply was cut off');
  if (finish !== 'stop') throw new Error(`the model stopped with "${finish}" (raise max tokens); not delivered`);
  const reply = concat(...parts);
  const reqHash = bytesToHex(sha256(sealed.bytes)), resHash = bytesToHex(sha256(reply));
  const s = await ohttpJson(ro, 'GET', `/v1/signature?id=${encodeURIComponent(d.id ?? '')}&model=${encodeURIComponent(m.id)}`);
  if (s.status !== 200 || s.data?.signing_algo !== 'ed25519' || s.data.text !== `${m.id}:${reqHash}:${resHash}`) throw new Error('the enclave signature for this answer is missing or covers other bytes');
  const fin = { chatId: d.id, requestHash: reqHash, responseHash: resHash };
  const rr = await makeReceipt(ro, { ...v, keyLogHead: kl.head } as any, [{ role: 'user', content }], answer, fin).catch(() => undefined);
  const proof: EnclaveProof = {
    kind: 'r0-azzle-proof', v: 1, taskId: o.taskId, worker: o.worker.toLowerCase(), model: m.id, evidence: v.evidence,
    request: b64(sealed.bytes), reply: b64(reply),
    enclaveSig: { text: s.data.text, signature: s.data.signature, signing_key: s.data.signing_address },
    opening: sealed.opening,
    ...(Object.keys(composeFiles).length ? { composeFiles } : {}),
    ...(rr ? { r0Receipt: { ...rr, salt: undefined, content: undefined } } : {}),
  };
  const proofBytes = enc.encode(JSON.stringify(proof, null, 1));
  const base = {
    schemaVersion: 'azzle-receipt-v2' as const, taskId: o.taskId, worker: o.worker.toLowerCase(), completedAt: new Date().toISOString(),
    artifacts: [
      { type: 'file', uri: 'work.md', hash: sha256Hex0x(enc.encode(answer)), mimeType: 'text/markdown' },
      { type: 'file', uri: 'proof.json', hash: sha256Hex0x(proofBytes), mimeType: 'application/json' },
    ],
  };
  const delivery = { receipt: { ...base, receiptHash: receiptHashOf(base) }, work: answer, proof };
  await mustPassOwnVerifier(delivery, o.task);
  return delivery;
}

/** AZZLE-gpu: never hand in what our own verifier does not accept. Checks the bytes writeDelivery will write. The
 *  request was already sent and paid, so the delivery rides on the error (`.delivery`) and is not lost. */
export async function mustPassOwnVerifier(d: Delivery, task: string): Promise<void> {
  const own = await verifyDelivery({ receipt: d.receipt, work: enc.encode(d.work), proof: enc.encode(JSON.stringify(d.proof, null, 1)) }, { task });
  if (own.valid) return;
  const bad = own.steps.find((x) => !x.ok)!;
  throw Object.assign(new Error(`not handed in: this delivery does not pass its own verifier (${bad.id}: ${bad.detail})`), { delivery: d });
}

/** Writes receipt.json, work.md and proof.json (the proof exactly as hashed in the receipt). */
export function writeDelivery(dir: string, d: Delivery) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'work.md'), d.work);
  writeFileSync(path.join(dir, 'proof.json'), JSON.stringify(d.proof, null, 1));
  writeFileSync(path.join(dir, 'receipt.json'), JSON.stringify(d.receipt, null, 2) + '\n');
}
