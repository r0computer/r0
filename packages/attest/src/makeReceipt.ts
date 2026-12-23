// Builds and gets r0's signature on an answer receipt, the same way in the app and on the command line.
import { ohttpJson, type OhttpClientOpts } from './client.ts';
import { contentHash, reasoningHash, newSalt, verifyEnclaveSig, checkedFrom, type Receipt, type ReceiptCore } from './receipt.ts';
import { describeEngine } from './enginePolicy.ts';
import { bytesToHex } from './bytes.ts';
import { partsOf, partsHash, normUses } from './parts.ts';
import type { VerificationResult } from './types.ts';

/** `wire` is the conversation as receipts record it: text only (an image appears as its name, size and SHA-256). */
/** Receipts carry the enclave key as hex only (a fixed format, so a receipt can never carry text). NEAR and Tinfoil keys
 *  are hex already; a Chutes instance key (ML-KEM-768) arrives as base64, and the gateway refused to sign receipts
 *  holding it (P6d: Chutes answers had no receipt). It is written as the same bytes in hex. */
export function receiptKey(k: string): string {
  if (/^(?:0x)?[0-9a-fA-F]*$/.test(k)) return k;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(k)) return k; // not base64 either: left as is, the gateway rejects it
  const bin = atob(k);
  let h = '';
  for (let i = 0; i < bin.length; i++) h += bin.charCodeAt(i).toString(16).padStart(2, '0');
  return h;
}

export async function makeReceipt(o: OhttpClientOpts, v: VerificationResult & { keyLogHead?: any }, wire: { role: string; content: string }[], answer: string, fin: { chatId?: string; requestHash: string; responseHash: string }, reasoning?: string, usesIn?: readonly string[]): Promise<Receipt | undefined> {
  const uses = normUses(usesIn);
  const salt = newSalt();
  const core: ReceiptCore = {
    v: 1, kind: 'r0-answer-receipt', provider: v.provider, model: v.model, measurement: v.identity!.measurement,
    quoteHash: v.identity!.quoteHash ?? '', e2eeKey: receiptKey(v.identity!.e2eeKey!), verifiedAt: v.verifiedAt, answeredAt: new Date().toISOString(),
    chatId: fin.chatId ?? '', contentHash: contentHash(salt, wire, answer), requestHash: fin.requestHash, responseHash: fin.responseHash, demo: v.state === 'demo',
  };
  if (reasoning) core.reasoningHash = reasoningHash(salt, reasoning);
  core.partsHash = partsHash(partsOf(salt, wire, answer, uses)); // U-share
  // What was checked before sending, signed into the receipt with everything else.
  const engines = v.identity?.engines?.length ? [...new Set(v.identity.engines.map((e) => describeEngine(e as any)))].join('; ') : undefined;
  const checked = checkedFrom(v.state, v.checks, v.keyLogHead, engines);
  if (checked) core.checked = checked;
  if (fin.chatId) {
    try {
      const s = await ohttpJson(o, 'GET', `/v1/signature?id=${encodeURIComponent(fin.chatId)}&model=${encodeURIComponent(v.model)}`);
      if (s.status === 200 && s.data?.signing_algo === 'ed25519') {
        core.enclaveSig = { text: s.data.text, signature: s.data.signature, signing_key: s.data.signing_address, algo: 'ed25519' };
        if (!verifyEnclaveSig(core)) delete core.enclaveSig;
      }
    } catch { /* receipt without enclave signature */ }
  }
  const r = await ohttpJson(o, 'POST', '/receipts', core);
  if (r.status !== 200) return undefined;
  return { format: 2, core, receiptHash: r.data.receiptHash, r0: r.data.r0, ...(r.data.r0pq ? { r0pq: r.data.r0pq } : {}), salt: bytesToHex(salt), content: { messages: wire, answer, ...(reasoning ? { reasoning } : {}), uses } };
}
