// Conversation audit file: the proofs of every answer in one chat, in one file. Shareable by design: receipts carry
// only salted hashes (no conversation, no salt), and evidence holds provider reports, never chat text. Evidence is
// stored once per verification (answers verified by the same check share it). Checking it checks every receipt, redoes
// every attestation check offline, and binds each answer to the check it was made from (proofBundle.ts).
import type { Receipt } from './receipt.ts';
import { validEvidence, replayEvidence, type Evidence } from './evidence.ts';
import { bindCheck } from './proofBundle.ts';
import type { Check, VerificationResult } from './types.ts';

export const MAX_ANSWERS = 500;
export interface ChatProof { kind: 'r0-chat-proof'; v: 1; createdAt: string; answers: { receipt: Receipt; nonce?: string }[]; evidence: Record<string, Evidence> }

export function makeChatProof(items: { receipt: Receipt; evidence?: Evidence }[], createdAt = new Date().toISOString()): ChatProof {
  const evidence: Record<string, Evidence> = {};
  const answers = items.slice(0, MAX_ANSWERS).map(({ receipt, evidence: e }) => {
    const shareable: Receipt = { ...receipt, salt: undefined, content: undefined };
    if (e) evidence[e.nonce] = e;
    return { receipt: shareable, ...(e ? { nonce: e.nonce } : {}) };
  });
  return { kind: 'r0-chat-proof', v: 1, createdAt, answers, evidence };
}

export function isChatProof(x: any): x is ChatProof {
  return x?.kind === 'r0-chat-proof' && x.v === 1 && Array.isArray(x.answers) && x.answers.length <= MAX_ANSWERS && x.answers.every((a: any) => a?.receipt?.core && (a.nonce === undefined || typeof a.nonce === 'string'))
    && !!x.evidence && typeof x.evidence === 'object' && !Array.isArray(x.evidence)
    // Each evidence is stored under its own nonce, so an answer can only be bound to the evidence it names.
    && Object.entries(x.evidence).every(([k, e]: [string, any]) => validEvidence(e) && e.nonce === k);
}

export interface AnswerResult { index: number; model: string; answeredAt: string; receipt: Check[]; bind?: Check; attestation?: VerificationResult; ok: boolean; receiptOnly: boolean }

/** Checks every answer. `checkReceipt` is the caller's receipt check (browser or CLI, with or without network). */
export async function checkChatProof(cp: ChatProof, checkReceipt: (r: Receipt) => Promise<Check[]>, by = 'your browser'): Promise<{ ok: boolean; answers: AnswerResult[] }> {
  const replays = new Map<string, Promise<VerificationResult>>();
  const out: AnswerResult[] = [];
  for (const [index, a] of cp.answers.entries()) {
    const receipt = await checkReceipt(a.receipt);
    let bind: Check | undefined, attestation: VerificationResult | undefined;
    const e = a.nonce ? cp.evidence[a.nonce] : undefined;
    if (a.nonce && !e) bind = { id: 'bundle', label: 'The evidence is the check this receipt was made from', status: 'fail', detail: 'evidence named by this answer is missing from the file', by };
    else if (e) {
      if (!replays.has(a.nonce!)) replays.set(a.nonce!, replayEvidence(e).catch((err: any): VerificationResult => ({ state: 'failed', provider: e.provider, model: e.model, nonce: e.nonce, verifiedAt: e.capturedAt, summary: 'the evidence could not be checked',
        checks: [{ id: 'evidence', label: 'The evidence can be checked', status: 'fail', detail: `could not replay: ${String(err?.message ?? err).slice(0, 120)}`, by }] })));
      attestation = await replays.get(a.nonce!)!;
      bind = bindCheck(a.receipt, e, attestation, by);
    }
    const all = [...receipt, ...(bind ? [bind] : []), ...(attestation?.checks ?? [])];
    out.push({ index, model: a.receipt.core.model, answeredAt: a.receipt.core.answeredAt, receipt, bind, attestation, ok: !all.some((c) => c.status === 'fail'), receiptOnly: !bind });
  }
  return { ok: out.every((x) => x.ok), answers: out };
}

const answerChecks = (a: AnswerResult) => [...a.receipt, ...(a.bind ? [a.bind] : []), ...(a.attestation?.checks ?? [])];

/** One line for a whole audit. Never says "check out" for answers whose enclave check could not be redone. */
export function auditSummary(answers: AnswerResult[]): string {
  const n = answers.length, failed = answers.filter((a) => !a.ok).length;
  const only = answers.filter((a) => a.receiptOnly).length;
  const warned = answers.filter((a) => answerChecks(a).some((c) => c.status === 'warn')).length;
  const pl = (k: number, w: string) => `${k} ${w}${k === 1 ? '' : 's'}`;
  const onlyNote = !only ? '' : ` ${only === n ? (n === 1 ? 'It was' : `All ${n} were`) : `${pl(only, 'answer')} ${only === 1 ? 'was' : 'were'}`} checked by receipt only, because the attestation evidence was not kept.`;
  if (failed) return `${failed} of ${pl(n, 'answer')} failed a check.${onlyNote}`;
  if (!warned && !only) return n === 1 ? 'The answer checks out.' : `All ${n} answers check out.`;
  return `${n === 1 ? 'The answer passes' : `All ${n} answers pass`}${warned ? (n === 1 ? ' with warnings' : `, ${warned} with warnings`) : ''}.${onlyNote}`;
}
