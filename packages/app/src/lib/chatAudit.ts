// Builds a chat's audit file (attest/src/chatProof.ts) from what this device keeps: each answer's receipt (shared
// without conversation or salt) and, where still kept, the attestation evidence behind it.
import * as chats from './chats.ts';
import { loadEvidence } from './evidence.ts';
import { makeChatProof, type ChatProof } from '../../../attest/src/chatProof.ts';
import type { Msg } from './chats.ts';

export async function chatAudit(id: string): Promise<{ proof: ChatProof; answers: number; withEvidence: number } | undefined> {
  const c = await chats.load(id);
  if (!c) return undefined;
  const msgs: Msg[] = c.messages.flatMap((m) => (m.role === 'assistant' ? [m, ...(m.alt ? [m.alt] : [])] : []));
  const items = [];
  for (const m of msgs) {
    if (!m.receipt) continue;
    const evidence = m.verify?.nonce ? await loadEvidence(m.verify.nonce).catch(() => undefined) : undefined;
    items.push({ receipt: m.receipt, evidence });
  }
  const proof = makeChatProof(items);
  return { proof, answers: proof.answers.length, withEvidence: proof.answers.filter((a) => a.nonce).length };
}
