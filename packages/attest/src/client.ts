// Browser client for the r0 relay/gateway: wraps API calls in Oblivious HTTP so the relay sees only an opaque blob
// and the gateway never sees the client IP. Chat bodies are additionally encrypted to the attested enclave key.
import { encapsulateRequest, parseKeyConfig, parseKeyConfigList, pickKeyConfig, pfsKeyPair, pfsHeaderValue, PFS_HEADER, PFS_CHUNKED_RES, type KeyConfig } from './ohttp.ts';
import { KEM_XWING } from './hpke.ts';
import { encodeRequest, decodeResponse, padToBucket, StreamResponseDecoder } from './bhttp.ts';
import { encryptRequest, E2eeSseDecoder, type AnswerKey } from './e2ee.ts';
import { PadStripper, PAD_HEADER, PACE_HEADER, PACE_MODE_HEADER, answerClass } from './ssePad.ts';
import { enc, dec, hexToBytes, bytesToHex } from './bytes.ts';
import { lifetimeFor, lifetimeProblem, lifetimeTooLong } from './ohttpExt.ts';
import { sha256 } from '@noble/hashes/sha2.js';
import { traced } from './trace.ts';

export interface OhttpResponse { status: number; headers: [string, string][]; body: AsyncIterable<Uint8Array>; wire?: Wire }
/** What the relay sees of one exchange, filled in while the response is read. */
export interface Wire { requestBytes: number; chunks: number[]; startedAt: number; lastAt: number; /** answer sealed to a per-request key this device deleted (item 84) */ pfs?: boolean }
/** Summary kept with an answer: what the relay saw (it also sees the IP address). */
export interface RelayView { requestBytes: number; responseBytes: number; pieces: { size: number; count: number }[]; ms: number; paced?: boolean; /** review 96b: the answer started paced, but the pace padding ran out before its end */ paceCut?: boolean; /** U-speed2: the gateway used the Standard pace (absent: Strict) */ paceMode?: 'standard'; /** checked by this client: the answer's total is exactly a size class */ lengthClass?: boolean; /** bytes of padding this client removed (pace and size class), counted here (item 79) */ padBytes?: number; /** forward secrecy on the relay layer: the answer was sealed to a per-request key (item 84) */ pfs?: boolean; /** PHALA-relay: set by the app: which relay carried it (absent: r0's) */ via?: 'r0' | 'enclave' }

/** The model's reasoning in a streamed chunk (item 70): servers name it `reasoning` (newer) or `reasoning_content`. */
export function reasoningDelta(j: any): string | undefined {
  const d = j?.choices?.[0]?.delta;
  const r = d?.reasoning ?? d?.reasoning_content;
  return typeof r === 'string' && r ? r : undefined;
}

export function relayView(w: Wire): RelayView {
  const counts = new Map<number, number>();
  for (const n of w.chunks) counts.set(n, (counts.get(n) ?? 0) + 1);
  return {
    requestBytes: w.requestBytes, responseBytes: w.chunks.reduce((a, b) => a + b, 0),
    pieces: [...counts].map(([size, count]) => ({ size, count })).sort((a, b) => b.count - a.count || b.size - a.size).slice(0, 8),
    ms: Math.max(0, w.lastAt - w.startedAt),
    ...(w.pfs ? { pfs: true } : {}),
  };
}

async function* readStream(r: Response, w?: Wire): AsyncIterable<Uint8Array> {
  yield* streamChunks(r.body!, w);
}

/** Reads a ReadableStream with a reader loop. Never use `for await (... of stream)` on a ReadableStream:
 *  Safari (WebKit) has no async iterator on streams and throws "undefined is not a function" (U-safari). */
export async function* streamChunks(rs: ReadableStream<Uint8Array>, w?: Wire): AsyncGenerator<Uint8Array> {
  const reader = rs.getReader();
  try {
    for (;;) { const { value, done } = await reader.read(); if (w) w.lastAt = Date.now(); if (done) return; if (value) yield value; }
  } finally { reader.releaseLock(); }
}

/** Decrypts a chunked OHTTP response stream (outer or inner layer) into a decoded bhttp response. */
export async function openStream(src: AsyncIterable<Uint8Array>, opener: { push(d: Uint8Array, end?: boolean): Uint8Array[] }): Promise<OhttpResponse> {
  const it = src[Symbol.asyncIterator]();
  const dec2 = new StreamResponseDecoder();
  const pending: Uint8Array[] = [];
  let finished = false;
  const pump = async (): Promise<boolean> => {
    const { value, done } = await it.next();
    const pts = done ? opener.push(new Uint8Array(), true) : opener.push(value!);
    for (const p of pts) pending.push(...dec2.push(p));
    if (done) finished = true;
    return !done;
  };
  while (!dec2.status && !finished) await pump();
  if (!dec2.status) throw new Error('empty response');
  async function* body() {
    for (;;) {
      while (pending.length) yield pending.shift()!;
      if (finished) return;
      await pump();
    }
  }
  return { status: dec2.status, headers: dec2.headers, body: body() };
}

export async function collect(b: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for await (const c of b) parts.push(c);
  const n = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(n); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Largest plain OHTTP answer a client reads (the gateway's limit plus padding and sealing). */
export const PLAIN_RES_MAX = 9 * 1024 * 1024;

export interface OhttpClientOpts {
  relayUrl: string;
  /** Single X25519 key config (hex). Used only when no key list is given. */
  gatewayKeyConfig: string;
  /** RFC 9458 key config list (hex). The hybrid post-quantum (X-Wing) key is chosen when present. */
  gatewayKeyConfigs?: string;
  fetchImpl?: typeof fetch;
  /** Called once when the gateway says the key is unknown (it rotated): return the current key configs to retry with. */
  onKeyRejected?: () => Promise<{ gatewayKeyConfig: string; gatewayKeyConfigs?: string; gatewayKeysExt?: string }>;
  /** Key lifetimes, application/ohttp-keys-ext-00 (hex, from /config). When given, a key outside its lifetime is not
   *  used (the configuration is reloaded once, like a rejected key) and a key missing from the list stops the send. */
  gatewayKeysExt?: string;
  /** Review 97b: refuse to send when the gateway states no key lifetimes (live gateways always do). */
  requireLifetimes?: boolean;
  /** SA-pqdown: refuse to send unless the hybrid post-quantum (X-Wing) key is offered and readable. Live gateways
   *  always offer it; the X25519 key exists only for older app versions, so a list that is missing, damaged or
   *  X25519-only is a downgrade, not something to fall back to quietly. */
  requirePq?: boolean;
  /** Clock for the lifetime check (ms since 1970); tests only. */
  now?: () => number;
  /** Forward-secret answers (draft-schinazi-httpbis-ohttp-pfs-01). Default on; a gateway that answers without it is refused. */
  /** Item 125: plain RFC 9458 messages (message/ohttp-req / -res) instead of the chunked draft, for standard relays
   *  that pass only those. The answer arrives whole, and without the forward-secrecy extension (chunked only). */
  plain?: boolean;
  pfs?: boolean;
  /** PHALA-relay: runs before every request (the enclave relay's check, cached for 10 minutes). A throw means nothing
   *  was sent. */
  beforeSend?: () => Promise<void>;
}

/** RFC 9458 5.3 problem type: the gateway does not have this key (unknown or expired). */
export const OHTTP_KEY_PROBLEM = 'https://iana.org/assignments/http-problem-types#ohttp-key';
export class OhttpKeyRejected extends Error { notSent = true }
/** SA-pqdown: the device itself refused r0's relay key configuration (no post-quantum key, no or too long lifetimes).
 *  Nothing was sent; unlike a lost connection this is a finding about r0's configuration, not the network. */
export class OhttpKeyRefused extends Error { notSent = true }
/** U-refund: what is known about a request that failed without an answer. `notSent`: the gateway did not open it (never
 *  sent, refused by the relay, or sealed to a retired key), so credits in it are unspent. `noResponse`: the connection
 *  failed or the relay reported an error, so the gateway may or may not have received it. */
export interface SendFailure { notSent?: boolean; noResponse?: boolean; /** the provider had started to answer (status 200) before the error: the credits are spent */ started?: boolean }
const unsent = (e: any) => Object.assign(e instanceof Error ? e : new Error(String(e)), { notSent: true });

/** The gateway key a request will use: X-Wing when the gateway offers it. */
export function gatewayKeyFor(o: OhttpClientOpts): KeyConfig {
  let k: KeyConfig | undefined;
  if (o.gatewayKeyConfigs) { try { k = pickKeyConfig(parseKeyConfigList(hexToBytes(o.gatewayKeyConfigs))); } catch { /* fall back */ } }
  k ??= parseKeyConfig(hexToBytes(o.gatewayKeyConfig));
  if (o.requirePq && k.kemId !== KEM_XWING) throw new OhttpKeyRefused('r0 did not offer its post-quantum relay key (X25519 + ML-KEM-768), so nothing was sent');
  return k;
}

export async function ohttpFetch(o: OhttpClientOpts, method: string, path: string, headers: [string, string][] = [], body: Uint8Array = new Uint8Array(), retried = false, signal?: AbortSignal): Promise<OhttpResponse> {
  if (signal?.aborted) throw unsent(new DOMException('stopped; nothing was sent', 'AbortError'));
  if (o.beforeSend && !retried) await o.beforeSend().catch((e) => { throw unsent(e); });
  // Padded to a size bucket, so the relay (which also sees your IP) learns only a coarse size class.
  const kc = gatewayKeyFor(o);
  if (o.gatewayKeysExt === undefined && o.requireLifetimes) throw new OhttpKeyRefused('r0 did not state how long its relay keys live, so nothing was sent');
  if (o.gatewayKeysExt !== undefined) {
    // Review 97b: a key stated to live longer than r0 promises (25 hours) is refused outright, not reloaded.
    const long = lifetimeTooLong(lifetimeFor(o.gatewayKeysExt, kc, hexToBytes));
    if (long) throw new OhttpKeyRefused(long + '; nothing was sent');
    // Item 85: the key's lifetime in the standard binary form; a malformed list or a missing key stops here.
    // Review 85a: a key outside its lifetime means the configuration is probably old, so it is reloaded once. If the
    // freshly loaded configuration still shows the problem, the device clock is off (the gateway is the authority on
    // its own keys and refuses retired ones), so the send goes ahead instead of locking out devices with a wrong clock.
    const problem = lifetimeProblem(lifetimeFor(o.gatewayKeysExt, kc, hexToBytes), Math.floor((o.now ?? Date.now)() / 1000));
    if (problem && !retried) {
      if (!o.onKeyRejected) throw new OhttpKeyRejected(problem + '; nothing was sent');
      const k = await o.onKeyRejected().catch((e) => { throw unsent(e); });
      o.gatewayKeyConfig = k.gatewayKeyConfig; o.gatewayKeyConfigs = k.gatewayKeyConfigs; o.gatewayKeysExt = k.gatewayKeysExt;
      return ohttpFetch(o, method, path, headers, body, true, signal);
    }
  }
  // A fresh key for this request only: the gateway seals the answer to it, and it is wiped once the answer is open,
  // so a later theft of the gateway key cannot open a recorded answer (item 84).
  const pfs = o.pfs === false || o.plain ? undefined : pfsKeyPair(kc.kemId);
  const hs: [string, string][] = pfs ? [...headers, [PFS_HEADER, pfsHeaderValue(pfs.pk)]] : headers;
  const breq = padToBucket(encodeRequest({ method, scheme: 'https', authority: 'r0-gateway', path, headers: hs, body }));
  try {
    return await traced('relay ' + method + ' ' + path.split('?')[0], sendSealed(o, method, path, headers, body, retried, kc, breq, pfs, false, signal));
  } finally {
    pfs?.sk.fill(0); // review 85a: on every path (network error, abort, bad or short answer), not only on success
  }
}

/** P3e: how long to wait before the one retry after the relay's per-address limit (429). Nothing was opened then. */
export let RELAY_BUSY_WAIT_MS = 5000;
export function setRelayBusyWait(ms: number) { RELAY_BUSY_WAIT_MS = ms; }
async function sendSealed(o: OhttpClientOpts, method: string, path: string, headers: [string, string][], body: Uint8Array, retried: boolean, kc: KeyConfig, breq: Uint8Array, pfs: { kemId: number; pk: Uint8Array; sk: Uint8Array } | undefined, busyRetried = false, signal?: AbortSignal): Promise<OhttpResponse> {
  const { encRequest, ctx } = await encapsulateRequest(kc, breq, { chunked: !o.plain, pfs });
  const f = o.fetchImpl ?? fetch;
  const startedAt = Date.now();
  const r = await f(o.relayUrl, { method: 'POST', headers: { 'content-type': o.plain ? 'message/ohttp-req' : 'message/ohttp-chunked-req' }, body: encRequest as any, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', ...(signal ? { signal } : {}) })
    .catch((e: any) => { throw Object.assign(e instanceof Error ? e : new Error(String(e)), { noResponse: true }); });
  if (r.status === 429) {
    // The relay refused before forwarding (too many requests from this address this minute): nothing reached the
    // gateway, so sending the same request again (freshly sealed) is safe. Once, after a short wait.
    try { await r.body?.cancel(); } catch { /* */ }
    if (!busyRetried) {
      await new Promise<void>((ok) => { const t = setTimeout(ok, RELAY_BUSY_WAIT_MS); signal?.addEventListener('abort', () => { clearTimeout(t); ok(); }, { once: true }); });
      if (signal?.aborted) throw unsent(new DOMException('stopped; nothing was sent', 'AbortError'));
      return sendSealed(o, method, path, headers, body, retried, kc, breq, pfs, true, signal);
    }
    throw unsent('Too many requests from this connection right now. Wait a minute, then try again.');
  }
  if (!r.ok || !r.body) {
    let msg = `relay error ${r.status}`, type = '';
    try { const j = await r.json(); msg = j.error ?? j.title ?? msg; type = j.type ?? ''; } catch { /* */ }
    if (type === OHTTP_KEY_PROBLEM) {
      // The gateway rotated its key. Nothing was decrypted; fetch the current keys and send once more.
      if (!retried && o.onKeyRejected) {
        const k = await o.onKeyRejected().catch((e) => { throw unsent(e); });
        o.gatewayKeyConfig = k.gatewayKeyConfig; o.gatewayKeyConfigs = k.gatewayKeyConfigs; o.gatewayKeysExt = k.gatewayKeysExt;
        return ohttpFetch(o, method, path, headers, body, true, signal);
      }
      throw new OhttpKeyRejected(msg);
    }
    throw Object.assign(new Error(msg), { noResponse: true });
  }
  const ctype = (r.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (o.plain) {
    // Item 125: one sealed message; read whole (bounded), opened, then decoded as a known-length response.
    if (ctype !== 'message/ohttp-res') throw new Error(`the relay answered ${ctype || 'without a type'} to a plain OHTTP request`);
    const parts: Uint8Array[] = []; let n = 0;
    for await (const c of readStream(r)) { n += c.length; if (n > PLAIN_RES_MAX) throw new Error('plain OHTTP answer too large'); parts.push(c); }
    const sealed = new Uint8Array(n); { let off = 0; for (const p of parts) { sealed.set(p, off); off += p.length; } }
    const m = decodeResponse(await ctx.open(sealed));
    return { status: m.status, headers: m.headers, body: (async function* () { if (m.body.length) yield m.body; })(), wire: { requestBytes: encRequest.length, chunks: [sealed.length], startedAt, lastAt: Date.now() } };
  }
  const isPfs = ctype === PFS_CHUNKED_RES;
  if (pfs && !isPfs) { throw new Error('the gateway answered without forward secrecy (ohttp-pfs); not reading the answer'); }
  const opener = isPfs ? ctx.pfsOpener() : ctx.chunkedOpener();
  const wire: Wire = { requestBytes: encRequest.length, chunks: opener.sizes, startedAt, lastAt: startedAt, pfs: isPfs };
  return { ...(await openStream(readStream(r, wire), opener)), wire };
}

/** U5: attestation answers are public data; asking for them gzipped (inside the encrypted layer) cuts a report 3.5-6x. */
export const gzipWanted = (path: string) => path.startsWith('/attest/');
const GUNZIP_MAX = 16 * 1024 * 1024;
/** Decompresses a gzip body with the platform's DecompressionStream, refusing output beyond `max` bytes. */
export async function gunzip(data: Uint8Array, max = GUNZIP_MAX): Promise<Uint8Array> {
  const out = new Blob([data as any]).stream().pipeThrough(new DecompressionStream('gzip'));
  const parts: Uint8Array[] = []; let n = 0;
  for await (const c of streamChunks(out)) { n += c.length; if (n > max) throw new Error('compressed answer expands too far'); parts.push(c); }
  const all = new Uint8Array(n); let off = 0;
  for (const p of parts) { all.set(p, off); off += p.length; }
  return all;
}
export async function gzip(data: Uint8Array): Promise<Uint8Array> {
  return collect(streamChunks(new Blob([data as any]).stream().pipeThrough(new CompressionStream('gzip'))));
}
export const isGzip = (headers: [string, string][]) => headers.some(([k, v]) => k.toLowerCase() === 'content-encoding' && v.trim().toLowerCase() === 'gzip');
/** Collects a response body, undoing gzip when the gateway sent it so (only on request, see gzipWanted). */
export async function collectBody(r: OhttpResponse): Promise<Uint8Array> {
  const raw = await collect(r.body);
  return isGzip(r.headers) ? gunzip(raw) : raw;
}

/** NVIDIA's GPU check through r0: the evidence goes up gzipped (U5: ~4x fewer bytes from a phone), with NVIDIA's
 *  signing keys fetched at the same time. Returns NVIDIA's answer as status + parsed body (undefined if not JSON). */
export async function relayedNras(o: OhttpClientOpts, payload: string): Promise<{ status: number; body: unknown; jwks: unknown }> {
  const [r, k] = await Promise.all([
    gzip(enc.encode(payload)).then((z) => ohttpFetch(o, 'POST', '/attest/nras', [['content-type', 'application/json'], ['content-encoding', 'gzip'], ['accept-encoding', 'gzip']], z)),
    ohttpJson(o, 'GET', '/attest/nras-jwks'),
  ]);
  const text = dec.decode(await collectBody(r));
  let body: unknown;
  try { body = JSON.parse(text); } catch { if (r.status === 200) throw new Error('GPU attestation service sent an unreadable answer'); }
  // U-nraskey: a refused key set is "NVIDIA refused r0" (only when the evidence answer itself is usable).
  const { missingNrasKids, nrasKeysAnswer, nrasRefusal } = await import('./nvidia.ts');
  let jwks: unknown = r.status === 200 ? nrasKeysAnswer(k.status, k.data) : k.data;
  // U-nras: NVIDIA mints a new signing key every 20-30 minutes; if the answer names one the gateway's cached set lacks,
  // ask again for that key id (the gateway then refreshes from NVIDIA). Trust still comes from the pinned NVIDIA CA.
  const miss = r.status === 200 ? missingNrasKids(body, jwks) : [];
  if (miss.length) {
    const k2 = await ohttpJson(o, 'GET', '/attest/nras-jwks?kid=' + encodeURIComponent(miss[0]));
    if (nrasRefusal(k2.status, k2.data)) nrasKeysAnswer(k2.status, k2.data);
    if (k2.status === 200) jwks = k2.data;
  }
  return { status: r.status, body, jwks };
}

/** `signal` (NIGHT-48b) ends the request and the reading of its answer, e.g. after a time limit. */
export async function ohttpJson<T = any>(o: OhttpClientOpts, method: string, path: string, bodyObj?: unknown, signal?: AbortSignal): Promise<{ status: number; data: T }> {
  const hs: [string, string][] = [...(bodyObj ? [['content-type', 'application/json'] as [string, string]] : []), ...(gzipWanted(path) ? [['accept-encoding', 'gzip'] as [string, string]] : [])];
  const r = await ohttpFetch(o, method, path, hs, bodyObj ? enc.encode(typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj)) : undefined, false, signal);
  const b = dec.decode(await traced('body ' + path.split('?')[0], collectBody(r)));
  let data: any;
  try { data = JSON.parse(b); } catch { data = b; }
  return { status: r.status, data };
}

/** A model's attestation report for our nonce, through the relay. P6j: we can check a report shared with other devices
 *  (nonceBatch.ts), and when the provider's limit is used up the gateway says how long to wait: ask again then, at
 *  most twice. Any other refusal is an error with the gateway's words. */
export async function fetchReport(o: OhttpClientOpts, model: string, nonce: string, sleep: (ms: number) => Promise<unknown> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<any> {
  for (let k = 0; ; k++) {
    const r = await ohttpJson(o, 'GET', `/attest/report?model=${encodeURIComponent(model)}&nonce=${nonce}&batch=1`);
    if (r.status === 200) return r.data;
    const after = Number(r.data?.retryAfter);
    if (r.status === 503 && after > 0 && after <= 90 && k < 2) { await sleep(after * 1000); continue; }
    throw new Error(typeof r.data?.error === 'string' ? r.data.error.slice(0, 200) : `attestation unavailable (status ${r.status})`);
  }
}

/** Credits needed for one message: model base price + 1 per started 64 KiB of encrypted request beyond the first. */
export function creditsFor(base: number, bodyBytes: number, per64k = 1): number { return base + per64k * Math.floor(Math.max(0, bodyBytes - 1) / 65536); }

/** OpenAI-style content parts: text, or an image as a data URL (sent only inside the encrypted body). */
export type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
import type { Tool, ToolCall, ToolChoice } from './toolCalls.ts';
/** Settings of a request that go into the sealed body as they are (OpenAI names). r0 does not see them. */
export interface Sampling { temperature?: number; top_p?: number; presence_penalty?: number; frequency_penalty?: number; seed?: number; stop?: string | string[];
  tools?: Tool[]; tool_choice?: ToolChoice; parallel_tool_calls?: boolean;
  /** the answer's form; `json_schema` as in OpenAI's API */ response_format?: { type: 'text' | 'json_object' } | { type: 'json_schema'; json_schema: Record<string, unknown> } }
export interface ChatMessage { role: 'system' | 'user' | 'assistant' | 'tool'; content: string | ContentPart[]; /** calls the model made in this answer */ tool_calls?: ToolCall[]; /** role tool: the call this is the result of */ tool_call_id?: string }

/**
 * Sends a chat completion end-to-end encrypted to the attested enclave key (NEAR E2EE v4) through the relay and
 * gateway (outer OHTTP). Yields decrypted OpenAI chunk objects; verifies sequence numbers and the end marker.
 */
export interface ChatFinish { usage?: any; chatId?: string; requestHash: string; responseHash: string; relay?: RelayView; /** U-chutesorder2 (Chutes): every sealed piece carried a running count, so a moved piece would have been refused */ counted?: boolean }

export async function* privateChat(o: OhttpClientOpts, p: { model: string; e2eeKey: string; messages: ChatMessage[]; credits: string[] | ((bodyBytes: number) => Promise<string[]>); maxTokens?: number; signal?: AbortSignal; /** U-speed2: true or 'strict': Strict pace; 'standard': the fast one; false: none */ pace?: boolean | 'standard' | 'strict'; sampling?: Sampling; /** U-effort3: thinking level, only inside the encrypted body */ effort?: 'none' | 'low'; /** U-share-proof research: sees the hashed answer bytes and, at the end, the answer key (never sent anywhere by r0) */ tap?: { wire?(c: Uint8Array): void; key?(k: AnswerKey | undefined): void } }): AsyncGenerator<{ delta?: string; reasoning?: string; usage?: any; raw: any; finish?: ChatFinish }> {
  const sess = encryptRequest(p.e2eeKey, '/v1/chat/completions', { model: p.model, messages: p.messages, stream: true, max_tokens: p.maxTokens, ...p.sampling, ...(p.effort ? { reasoning_effort: p.effort } : {}) });
  const reqBytes = enc.encode(JSON.stringify(sess.body));
  const credits = typeof p.credits === 'function' ? await p.credits(reqBytes.length) : p.credits;
  const headers: [string, string][] = [['x-r0-model', p.model], ['x-r0-credits', credits.join(',')], ...(o.plain ? [] : [[PAD_HEADER, '1'], ...(p.pace === false ? [] : [[PACE_HEADER, '2'], ...(p.pace === 'standard' ? [[PACE_MODE_HEADER, 'standard']] : [])])] as [string, string][]), ...Object.entries(sess.headers)];
  const outer = await ohttpFetch(o, 'POST', '/v1/chat', headers, reqBytes, false, p.signal);
  if (outer.status !== 200) {
    const t = dec.decode(await collect(outer.body));
    let m = t; try { const j = JSON.parse(t); m = j.error?.message ?? j.error ?? t; } catch { /* */ }
    const err: any = new Error(typeof m === 'string' && m ? m : `gateway error ${outer.status}`); err.status = outer.status;
    throw err;
  }
  const d = new E2eeSseDecoder(sess);
  const td = new TextDecoder();
  const resHash = sha256.create();
  // The gateway pads the stream into fixed-size pieces (asked for above); the padding is removed before hashing and
  // parsing, so the hash covers exactly the enclave's bytes.
  const strip = new PadStripper();
  const take = function* (c: Uint8Array) {
    resHash.update(c);
    if (c.length) p.tap?.wire?.(c);
    for (const j of d.push(td.decode(c, { stream: true }))) {
      const delta = j.choices?.[0]?.delta?.content;
      yield { delta: typeof delta === 'string' ? delta : undefined, reasoning: reasoningDelta(j), raw: j };
    }
  };
  let rawBytes = 0, contentBytes = 0; // the answer as the gateway sent it (padding included), and without padding
  for await (const raw of outer.body) {
    if (p.signal?.aborted) return;
    rawBytes += raw.length;
    const c = strip.push(raw); contentBytes += c.length;
    yield* take(c);
  }
  const rest = strip.end(); contentBytes += rest.length;
  yield* take(rest);
  if (!d.done) throw Object.assign(new Error('answer stream was cut off'), { started: true });
  p.tap?.key?.(sess.answerKey());
  const said = (h: string) => outer.headers.some(([k, v]) => k.toLowerCase() === h && (v === '1' || (h === 'x-r0-paced' && v === 'standard')));
  const stdPace = outer.headers.some(([k, v]) => k.toLowerCase() === 'x-r0-paced' && v === 'standard');
  yield { usage: d.usage, raw: null, finish: { usage: d.usage, chatId: d.id, requestHash: bytesToHex(sha256(reqBytes)), responseHash: bytesToHex(resHash.digest()), ...(outer.wire ? { relay: { ...relayView(outer.wire), ...(said('x-r0-paced') ? (strip.cut ? { paceCut: true } : { paced: true, ...(stdPace ? { paceMode: 'standard' as const } : {}) }) : {}), ...(rawBytes > 0 && rawBytes === answerClass(rawBytes) ? { lengthClass: true } : {}), ...(rawBytes > contentBytes ? { padBytes: rawBytes - contentBytes } : {}) } } : {}) } };
}
