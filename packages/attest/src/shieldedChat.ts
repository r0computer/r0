// S1d: a Shielded chat through the relay. The body is the placeholder text the device prepared (personal data already
// swapped); the provider reads it, so it is not sealed to an enclave. The relay still hides the device's address, the
// credits are blind, and the answer comes back padded into fixed-size pieces.
import { ohttpFetch, collect, collectBody, type OhttpClientOpts, type ChatMessage } from './client.ts';
import { PadStripper, PAD_HEADER } from './ssePad.ts';
import { enc, dec } from './bytes.ts';

export async function* shieldedChat(o: OhttpClientOpts, p: { model: string; messages: ChatMessage[] | unknown[]; maxTokens?: number; /** S1d part 2: one invite ticket */ ticket?: string; /** S1-trial: one free trial token instead of a ticket and credits */ trial?: string; credits: (bodyBytes: number) => Promise<string[]>; signal?: AbortSignal;
  /** S1-dev: program tickets (SDK, local endpoint, r0 code), one per 64 KiB of request, instead of credits and a ticket */ program?: (bodyBytes: number) => Promise<string[]>; tools?: unknown[]; toolChoice?: string }): AsyncGenerator<{ delta?: string; /** U-shieldthink: the model's reasoning, before the answer */ reasoning?: string; /** S1-dev: pieces of tool calls */ toolCalls?: { index: number; id?: string; type?: 'function'; function?: { name?: string; arguments?: string } }[]; finish?: { reason: string } }> {
  const body = enc.encode(JSON.stringify({ model: p.model, messages: p.messages, ...(p.maxTokens ? { max_tokens: p.maxTokens } : {}), ...(p.tools ? { tools: p.tools, ...(p.toolChoice ? { tool_choice: p.toolChoice } : {}) } : {}) }));
  const pay: [string, string][] = p.program ? [['x-r0-program', (await p.program(body.length)).join(',')]] : p.trial ? [['x-r0-trial', p.trial]] : [['x-r0-credits', (await p.credits(body.length)).join(',')], ...(p.ticket ? [['x-r0-ticket', p.ticket] as [string, string]] : [])];
  const outer = await ohttpFetch(o, 'POST', '/v1/shielded', [...pay, ...(o.plain ? [] : [[PAD_HEADER, '1'] as [string, string]])], body, false, p.signal);
  if (outer.status !== 200) {
    const t = dec.decode(await collect(outer.body));
    let m = t; try { m = JSON.parse(t).error ?? t; } catch { /* plain text */ }
    let ticket: unknown; try { ticket = JSON.parse(t).ticket; } catch { /* plain text */ }
    let trial: unknown; try { trial = JSON.parse(t).trial; } catch { /* plain text */ }
    let program: unknown; try { program = JSON.parse(t).program; } catch { /* plain text */ }
    throw Object.assign(new Error(typeof m === 'string' && m ? m : `gateway error ${outer.status}`), { status: outer.status, ...(typeof ticket === 'string' ? { ticket } : {}), ...(typeof trial === 'string' ? { trial } : {}), ...(typeof program === 'string' ? { program } : {}) });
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
      const d = j?.choices?.[0]?.delta?.content, f = j?.choices?.[0]?.finish_reason, rs = j?.choices?.[0]?.delta?.reasoning;
      if (typeof f === 'string') reason = f;
      if (typeof rs === 'string' && rs) yield { reasoning: rs };
      if (typeof d === 'string' && d) yield { delta: d };
      const tc = j?.choices?.[0]?.delta?.tool_calls;
      if (Array.isArray(tc) && tc.length) yield { toolCalls: tc };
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

/** S1d part 2: asks for a batch of invite tickets (blinded requests) with the invite code, through the relay. Throws
 *  when no answer came (the caller keeps the requests and asks again with the same ones: they are not counted twice). */
export async function shieldedTickets(o: OhttpClientOpts, code: string, requests: string[], /** S1-dev: program tickets */ program = false): Promise<{ status: number; json: any }> {
  const r = await ohttpFetch(o, 'POST', '/v1/shielded/tickets', [['content-type', 'application/json']], enc.encode(JSON.stringify({ code, requests, ...(program ? { program: true } : {}) })));
  const raw = dec.decode(await collectBody(r));
  let j: any; try { j = JSON.parse(raw); } catch { j = { error: raw.slice(0, 200) }; }
  return { status: r.status, json: j };
}
