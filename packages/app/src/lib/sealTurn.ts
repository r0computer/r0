// PHALA-shield: the sealed Shielded transport. Loaded only when r0's /config lists a forwarder build
// (`shielded.seal`), so the quote checker stays off the first screen. Before each message this device:
//   1. checks r0's public key log and keeps only forwarder builds that are in it,
//   2. asks the forwarder (through r0's relay and gateway) for its quote with a fresh nonce and checks it,
//   3. seals the swapped text to the key that quote binds; r0's gateway passes ciphertext on,
//   4. checks the signed record that comes back inside the sealed answer.
// If any check fails nothing is sent and no credit or ticket is spent.
import type { Config, Model } from './api.ts';
import { ohttp } from './api.ts';
import { keyLogCheck, lastKeyLog } from './keyLog.ts';
import { ohttpJson, type ChatMessage } from '../../../attest/src/client.ts';
import { checkSealDoc, type SealDoc } from '../../../attest/src/shieldSeal.ts';
import { relayedFetcher } from '../../../attest/src/dcap.ts';
import { sealedShieldedChat, type SealedRecord } from '../../../attest/src/shieldSealedChat.ts';
import type { sealShielded } from '../../../attest/src/shieldSealRequest.ts';
import { bytesToHex, randomBytes } from '../../../attest/src/bytes.ts';

export const sealRefused = (why: string) => `Nothing was sent: this device could not check the Shielded forwarder enclave (${why}). Your credits and ticket were not used. Try again later, or pick a Verified model.`;
const notSent = (why: string) => Object.assign(new Error(sealRefused(why)), { notSent: true, sealRefused: true });

/** The forwarder's document, checked against builds that are both in /config and in r0's public key log. */
export async function checkedForwarder(c: Config): Promise<{ doc: SealDoc; composes: string[] }> {
  const named = c.shielded?.seal?.compose ?? [];
  const kl = await keyLogCheck(c);
  if (kl.status === 'fail') throw notSent("r0's public key log did not check");
  const logged = new Set((lastKeyLog()?.entries ?? []).filter((e) => e.kind === 'forwarder-compose').map((e) => e.value));
  const composes = named.filter((x) => logged.has(x));
  if (!composes.length) throw notSent("its build is not in r0's public key log");
  const o = ohttp(c);
  const nonce = bytesToHex(randomBytes(32));
  let r: { status: number; data: any };
  try { r = await ohttpJson(o, 'GET', `/v1/shielded/seal?nonce=${nonce}`); } catch { throw notSent('it did not answer'); }
  if (r.status !== 200) throw notSent('it did not answer');
  const chk = await checkSealDoc(r.data, nonce, { published: { compose: composes }, fetchCollateral: relayedFetcher((quote) => ohttpJson(o, 'POST', '/attest/collateral', { quote })), allowSimulated: c.mode === 'demo' });
  if (!chk.ok) throw notSent(chk.problems[0] ?? 'the check failed');
  return { doc: r.data as SealDoc, composes };
}

export async function* sealedTransport(c: Config, a: { model: Model; messages: ChatMessage[]; maxTokens: number; signal?: AbortSignal; ticket?: string; trial?: string; credits: (bodyBytes: number) => Promise<string[]> }, seal: typeof sealShielded): AsyncGenerator<{ delta?: string; reasoning?: string; record?: SealedRecord; finish?: { reason: string } }> {
  const f = await checkedForwarder(c);
  if (a.signal?.aborted) throw Object.assign(new Error('stopped'), { notSent: true });
  for await (const ev of sealedShieldedChat(ohttp(c), { doc: f.doc, composes: f.composes, model: a.model.id, messages: a.messages as any, maxTokens: a.maxTokens, ticket: a.ticket, trial: a.trial, credits: a.credits, signal: a.signal, seal })) {
    if (ev.toolCalls) continue; // chats send no tools
    yield ev as any;
  }
}
