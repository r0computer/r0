// Chat with an EHBP provider: the body is sealed (hybrid X-Wing preferred) to the key the browser just verified in the
// enclave's attestation, sent through the r0 relay and gateway inside OHTTP, and the sealed answer is opened here.
// r0 sees neither the question nor the answer. Same event shape as privateChat (NEAR E2EE).
import { reasoningDelta } from './client.ts';
import { sealRequest } from './ehbp.ts';
import { KEM_XWING, KEM_DHKEM_X25519 } from './hpke.ts';
import { ohttpFetch, collect, relayView, type OhttpClientOpts, type ChatMessage, type ChatFinish, type Sampling } from './client.ts';
import { enc, dec, hexToBytes, bytesToHex } from './bytes.ts';
import { SearchReader, SEARCH_FIELDS, type SearchUse } from './searchEvents.ts';
import { sha256 } from '@noble/hashes/sha2.js';

export interface SealedChatParams {
  /** r0 model id (routes at the gateway) and the provider's own id (inside the sealed body). */
  model: string; providerModel: string;
  e2eeKey: string; kem: 'xwing' | 'x25519'; host: string;
  messages: ChatMessage[];
  /** Sent inside the sealed body: the provider scopes its prompt cache to it (no cache sharing across users or chats). */
  cacheSecret?: string;
  credits: string[] | ((bodyBytes: number) => Promise<string[]>);
  maxTokens?: number; signal?: AbortSignal;
  /** U-websearch: let the provider's search enclave search the web for this message (paid; the gateway is told). */
  search?: boolean;
  /** U-effort: how much the model thinks first; only inside the sealed body, the gateway is not told. */
  effort?: 'none' | 'low';
  sampling?: Sampling;
}

export async function* sealedChat(o: OhttpClientOpts, p: SealedChatParams): AsyncGenerator<{ delta?: string; reasoning?: string; usage?: any; raw: any; finish?: ChatFinish; search?: SearchUse }> {
  const plain = enc.encode(JSON.stringify({ model: p.providerModel, messages: p.messages, stream: true, max_tokens: p.maxTokens, stream_options: { include_usage: true }, ...p.sampling, ...(p.cacheSecret ? { user_cache_secret: p.cacheSecret } : {}), ...(p.search ? SEARCH_FIELDS : {}), ...(p.effort ? { reasoning_effort: p.effort } : {}) }));
  const s = sealRequest(p.kem === 'xwing' ? KEM_XWING : KEM_DHKEM_X25519, hexToBytes(p.e2eeKey), plain);
  const credits = typeof p.credits === 'function' ? await p.credits(s.body.length) : p.credits;
  const headers: [string, string][] = [['x-r0-model', p.model], ['x-r0-credits', credits.join(',')], ['ehbp-encapsulated-key', s.encHex], ['x-r0-enclave-host', p.host],
    // U-bind: the gateway holds the sealed body to an output limit; without this a smaller limit of ours would be raised.
    ...(p.maxTokens ? [['x-r0-max-output', String(p.maxTokens)] as [string, string]] : []),
    ...(p.search ? [['x-r0-search', '1'] as [string, string]] : [])];
  const outer = await ohttpFetch(o, 'POST', '/v1/chat', headers, s.body, false, p.signal);
  const nonce = outer.headers.find(([k]) => k.toLowerCase() === 'ehbp-response-nonce')?.[1];
  if (outer.status !== 200 || !nonce) {
    const raw = await collect(outer.body);
    let m = '';
    if (nonce) { try { m = dec.decode(concatAll(s.responseOpener(nonce).push(raw, true))); } catch { /* */ } } else m = dec.decode(raw);
    try { const j = JSON.parse(m); m = j.error?.message ?? j.error ?? m; } catch { /* */ }
    const err: any = new Error(typeof m === 'string' && m ? m.slice(0, 200) : `gateway error ${outer.status}`); err.status = outer.status === 200 ? 502 : outer.status; err.started = outer.status === 200;
    throw err;
  }
  const opener = s.responseOpener(nonce);
  const td = new TextDecoder();
  const resHash = sha256.create();
  const reader = p.search ? new SearchReader() : undefined;
  let buf = '', done = false, usage: any, id: string | undefined;
  const lines = function* (text: string) {
    buf += text;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) yield l; }
  };
  const handle = function* (pts: Uint8Array[]) {
    for (const pt of pts) for (const l of lines(td.decode(pt, { stream: true }))) {
      if (!l.startsWith('data:')) continue;
      const d = l.slice(5).trim();
      if (d === '[DONE]') { done = true; continue; }
      let j: any; try { j = JSON.parse(d); } catch { continue; }
      if (j.error) throw Object.assign(new Error(String(j.error.message ?? j.error).slice(0, 200)), { status: 502, started: true });
      id ??= j.id;
      if (j.usage) usage = j.usage;
      let delta = j.choices?.[0]?.delta?.content;
      const ends = !!j.choices?.[0]?.finish_reason;
      if (ends) done = true;
      if (reader) {
        reader.annotations(j.choices?.[0]?.delta?.annotations);
        delta = reader.push(typeof delta === 'string' ? delta : '', ends) || undefined;
      }
      yield { delta: typeof delta === 'string' ? delta : undefined, reasoning: reasoningDelta(j), raw: j, ...(reader ? { search: reader.use() } : {}) };
    }
  };
  for await (const c of outer.body) {
    resHash.update(c);
    if (p.signal?.aborted) return;
    yield* handle(opener.push(c));
  }
  yield* handle(opener.push(new Uint8Array(), true));
  if (!done) throw new Error('answer stream was cut off');
  yield { usage, raw: null, ...(reader ? { search: reader.use() } : {}), finish: { usage, chatId: undefined, requestHash: bytesToHex(sha256(s.body)), responseHash: bytesToHex(resHash.digest()), ...(outer.wire ? { relay: relayView(outer.wire) } : {}) } };
}

function concatAll(a: Uint8Array[]): Uint8Array { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; }
