// PHALA-shield: a Shielded chat through the forwarder enclave. The device has checked the forwarder's quote
// (shieldSeal.ts checkSealDoc), seals the swapped text to the key only that enclave holds, and r0's gateway passes
// ciphertext on (it checks tickets, credits and the daily cap, with token counts only). At the end the forwarder's
// signed record comes back inside the sealed answer, with the salt; this file checks it against what was sent and
// what came back. Names are still swapped on the device before any of this.
import { ohttpFetch, collect, type OhttpClientOpts } from './client.ts';
import type { SealDoc } from './shieldSealDoc.ts';
import type { sealShielded as SealFn } from './shieldSealRequest.ts';
import { checkRecord, RECORD_KIND, type ShieldRecord, type RecordCheck } from './shieldRecord.ts';
import { bytesToHex, randomBytes, dec } from './bytes.ts';

export interface SealedRecord { record: ShieldRecord; salt: string; ok: boolean; checks: RecordCheck[] }

export async function* sealedShieldedChat(o: OhttpClientOpts, p: {
  doc: SealDoc; composes: string[]; model: string; messages: { role: string; content: string }[] | unknown[]; maxTokens?: number;
  ticket?: string; trial?: string; credits: (bodyBytes: number) => Promise<string[]>; program?: (bodyBytes: number) => Promise<string[]>;
  tools?: unknown[]; toolChoice?: string; signal?: AbortSignal; rid?: string;
  /** sealShielded from shieldSealRequest.ts (passed in so the app keeps it in its first-screen code; see there) */
  seal: typeof SealFn;
}): AsyncGenerator<{ delta?: string; reasoning?: string; toolCalls?: unknown[]; record?: SealedRecord; finish?: { reason: string } }> {
  const rid = p.rid ?? bytesToHex(randomBytes(32));
  const payload = { model: p.model, messages: p.messages, rid, ...(p.maxTokens ? { max_tokens: p.maxTokens } : {}), ...(p.tools ? { tools: p.tools, ...(p.toolChoice ? { tool_choice: p.toolChoice } : {}) } : {}) };
  const s = p.seal(p.doc, payload);
  const pay: [string, string][] = p.program ? [['x-r0-program', (await p.program(s.body.length)).join(',')]] : p.trial ? [['x-r0-trial', p.trial]] : [['x-r0-credits', (await p.credits(s.body.length)).join(',')], ...(p.ticket ? [['x-r0-ticket', p.ticket] as [string, string]] : [])];
  const outer = await ohttpFetch(o, 'POST', '/v1/shielded', [...pay, ...Object.entries(s.headers)], s.body, false, p.signal);
  if (outer.status !== 200) {
    const t = dec.decode(await collect(outer.body));
    let m = t; try { m = JSON.parse(t).error ?? t; } catch { /* plain text */ }
    throw Object.assign(new Error(typeof m === 'string' && m ? m : `gateway error ${outer.status}`), { status: outer.status });
  }
  const nonce = outer.headers.find(([k]) => k.toLowerCase() === 'ehbp-response-nonce')?.[1];
  const opener = s.opener(nonce);
  let buf = '', done = false, reason = 'stop', answer = '';
  let rec: { record: ShieldRecord; salt: string } | undefined;
  const lines = function* (text: string) {
    buf += text;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') { done = true; continue; }
      let j: any; try { j = JSON.parse(data); } catch { continue; }
      if (j?.r0_record?.kind === RECORD_KIND && typeof j.salt === 'string') { rec = { record: j.r0_record, salt: j.salt }; continue; }
      const c = j?.choices?.[0], d = c?.delta?.content, f = c?.finish_reason, rs = c?.delta?.reasoning, tc = c?.delta?.tool_calls;
      if (typeof f === 'string') reason = f;
      if (typeof rs === 'string' && rs) yield { reasoning: rs };
      if (typeof d === 'string' && d) { answer += d; yield { delta: d }; }
      if (Array.isArray(tc) && tc.length) { answer += JSON.stringify(tc); yield { toolCalls: tc }; }
    }
  };
  for await (const raw of outer.body) {
    if (p.signal?.aborted) return;
    yield* lines(opener.push(raw));
  }
  yield* lines(opener.push(new Uint8Array(), true));
  if (!done) throw Object.assign(new Error('answer stream was cut off'), { started: true });
  if (rec) {
    const c = checkRecord(rec.record, { signKey: p.doc.signKey, composes: p.composes, rid, salt: rec.salt, messages: p.messages as any, answer, model: p.model });
    yield { record: { ...rec, ...c } };
  } else yield { record: { record: undefined as any, salt: '', ok: false, checks: [{ id: 'shape', label: 'The forwarder sent a signed record', status: 'fail' }] } };
  yield { finish: { reason } };
}
