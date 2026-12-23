// P6c: chat with a Chutes model instance. The device seals the request to the ML-KEM-768 key of the instance it just
// checked, sends it through the r0 relay and gateway inside OHTTP, and opens the sealed stream here. r0 sees neither
// the question nor the answer. Same event shape as privateChat and sealedChat.
import { reasoningDelta, ohttpFetch, collect, relayView, type OhttpClientOpts, type ChatMessage, type ChatFinish, type Sampling } from './client.ts';
import { sealChutesRequest, ChutesStreamOpener } from './chutesE2e.ts';
import { bytesToHex, dec } from './bytes.ts';
import { sha256 } from '@noble/hashes/sha2.js';

export interface ChutesChatParams {
  /** r0 model id (routes at the gateway, "chutes/<provider id>") */
  model: string;
  /** checked instance: id and ML-KEM-768 key (base64) from the verified report */
  instanceId: string; e2eeKey: string;
  messages: ChatMessage[];
  credits: string[] | ((bodyBytes: number) => Promise<string[]>);
  maxTokens?: number; signal?: AbortSignal; sampling?: Sampling;
  /** U-chutesorder2: ask the instance for a running token count in every sealed chunk (stream_options). */
  continuousUsage?: boolean;
}

/** The body sealed to the instance (only it reads this). */
export function chutesBody(p: Pick<ChutesChatParams, 'model' | 'messages' | 'maxTokens' | 'sampling' | 'continuousUsage'>): Record<string, unknown> {
  return { model: p.model.replace(/^chutes\//, ''), messages: p.messages, stream: true, ...(p.maxTokens ? { max_tokens: p.maxTokens } : {}), ...(p.continuousUsage ? { stream_options: { include_usage: true, continuous_usage_stats: true } } : {}), ...p.sampling };
}

export async function* chutesChat(o: OhttpClientOpts, p: ChutesChatParams): AsyncGenerator<{ delta?: string; reasoning?: string; usage?: any; raw: any; finish?: ChatFinish }> {
  const s = await sealChutesRequest(p.e2eeKey, chutesBody(p));
  const credits = typeof p.credits === 'function' ? await p.credits(s.body.length) : p.credits;
  const outer = await ohttpFetch(o, 'POST', '/v1/chat', [['x-r0-model', p.model], ['x-r0-credits', credits.join(',')], ['x-r0-chutes-instance', p.instanceId]], s.body, false, p.signal);
  if (outer.status !== 200) {
    const raw = dec.decode(await collect(outer.body));
    let m = raw, code: string | undefined;
    try { const j = JSON.parse(raw); m = j.error?.message ?? j.error ?? j.detail ?? raw; code = j.code; } catch { /* */ }
    throw Object.assign(new Error(typeof m === 'string' && m ? m.slice(0, 200) : `gateway error ${outer.status}`), { status: outer.status, code });
  }
  const opener = new ChutesStreamOpener(s.responseSk);
  const td = new TextDecoder();
  const resHash = sha256.create();
  let buf = '';
  const relayNotes: string[] = [];
  const handle = function* (text: string) {
    buf += text;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i); buf = buf.slice(i + 1);
      for (const ev of opener.line(l)) {
        if (ev.kind === 'relay') { relayNotes.push(ev.text); continue; } // never shown as the model's words
        if (ev.kind !== 'data') continue;
        const j = ev.json;
        if (j?.error) throw Object.assign(new Error(String(j.error.message ?? j.error).slice(0, 200)), { status: 502, started: true });
        const delta = j?.choices?.[0]?.delta?.content;
        yield { delta: typeof delta === 'string' ? delta : undefined, reasoning: reasoningDelta(j), raw: j };
      }
    }
  };
  for await (const c of outer.body) {
    resHash.update(c);
    if (p.signal?.aborted) return;
    yield* handle(td.decode(c, { stream: true }));
  }
  yield* handle(td.decode() + '\n');
  if (!opener.complete()) {
    const why = relayNotes.find((n) => /e2e_error/.test(n));
    throw Object.assign(new Error(why ? 'the provider reported an error before the answer was complete' : 'answer stream was cut off (no sealed end from the enclave)'), { status: 502, started: true });
  }
  const usage = opener.usage;
  yield { usage, raw: null, finish: { usage, chatId: undefined, ...(opener.allCounted ? { counted: true } : {}), requestHash: bytesToHex(sha256(s.body)), responseHash: bytesToHex(resHash.digest()), ...(outer.wire ? { relay: relayView(outer.wire) } : {}) } };
}
