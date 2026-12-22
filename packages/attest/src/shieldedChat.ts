// S1d: a Shielded chat through the relay. The body is the placeholder text the device prepared (personal data already
// swapped); the provider reads it, so it is not sealed to an enclave. The relay still hides the device's address, the
// credits are blind, and the answer comes back padded into fixed-size pieces.
import { ohttpFetch, collect, type OhttpClientOpts, type ChatMessage } from './client.ts';
import { PadStripper, PAD_HEADER } from './ssePad.ts';
import { enc, dec } from './bytes.ts';

export async function* shieldedChat(o: OhttpClientOpts, p: { model: string; messages: ChatMessage[]; maxTokens?: number; credits: (bodyBytes: number) => Promise<string[]>; signal?: AbortSignal }): AsyncGenerator<{ delta?: string; finish?: { reason: string } }> {
  const body = enc.encode(JSON.stringify({ model: p.model, messages: p.messages, ...(p.maxTokens ? { max_tokens: p.maxTokens } : {}) }));
  const credits = await p.credits(body.length);
  const outer = await ohttpFetch(o, 'POST', '/v1/shielded', [['x-r0-credits', credits.join(',')], ...(o.plain ? [] : [[PAD_HEADER, '1'] as [string, string]])], body, false, p.signal);
  if (outer.status !== 200) {
    const t = dec.decode(await collect(outer.body));
    let m = t; try { m = JSON.parse(t).error ?? t; } catch { /* plain text */ }
    throw Object.assign(new Error(typeof m === 'string' && m ? m : `gateway error ${outer.status}`), { status: outer.status });
  }
  const strip = new PadStripper();
  const td = new TextDecoder();
  let buf = '', done = false, reason = 'stop';
  const lines = function* (c: Uint8Array) {
    buf += td.decode(c, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') { done = true; continue; }
      let j: any; try { j = JSON.parse(data); } catch { continue; }
      const d = j?.choices?.[0]?.delta?.content, f = j?.choices?.[0]?.finish_reason;
      if (typeof f === 'string') reason = f;
      if (typeof d === 'string' && d) yield { delta: d };
    }
  };
  for await (const raw of outer.body) {
    if (p.signal?.aborted) return;
    yield* lines(strip.push(raw));
  }
  yield* lines(strip.end());
  if (!done) throw Object.assign(new Error('answer stream was cut off'), { started: true });
  yield { finish: { reason } };
}
