// X3 (2): r0 for programs, in the shape of the OpenAI client:
//   const r0 = new R0({ privateKey });                       // or { free: true }
//   const res = await r0.chat.completions.create({ model, messages });
// Everything happens in this process, by the same code as `r0 serve` (agent.ts) and the app: the enclave and r0's key
// log are checked, the conversation is encrypted to the enclave, credits are bought with x402 (test USDC on Base Sepolia
// only) and the answer comes back with its receipt. A failed check throws, and nothing was sent.
import { agentHandler, plainError, notListedText, TokenPool, creditsDir, savedCredits, x402Credits, codeCredits, type TokenSource, type CreditsStore, type Payer } from './agent.ts';
import { DEFAULT_API, NODE, verifyEnclave, verifyReceiptFile, verifyShare, verifyShieldRecord, relayCheckNow, type Options } from './sdk.ts';
import type { ChatMessage, Sampling } from '../../attest/src/client.ts';
import type { ToolCall, ToolCallDelta } from '../../attest/src/toolCalls.ts';
import type { Receipt } from '../../attest/src/receipt.ts';
import { isReceipt } from '../../attest/src/receiptCheck.ts';
import { pastedKey, keyProblem, HEX_KEY } from './pasted.ts';
import { identityLine } from '../../attest/src/identityLine.ts';

/** U-identity-c: the line goes first in the first system message (one leading system message suits every template). */
export function withIdentity(messages: CompletionParams['messages'], line: string): CompletionParams['messages'] {
  const [first, ...rest] = messages as { role: string; content?: unknown }[];
  if (first?.role === 'system' && typeof first.content === 'string') return [{ ...first, content: `${line}\n\n${first.content}` }, ...rest];
  return [{ role: 'system', content: line }, ...messages] as CompletionParams['messages'];
}

export interface R0Options extends Options {
  /** Base Sepolia test wallet (hex) that pays for credits with x402. It signs USDC authorizations for packs, nothing else. */ privateKey?: string;
  /** The same with a wallet that signs itself (a viem account, or the visitor's own wallet in a web page): it is asked to sign once per pack. */ wallet?: Payer;
  /** A credit code from r0's owner (r0c-...): claimed once through the relay into creditsFile or creditsStore, then spent like bought credits. */ code?: string;
  /** Use the public free tier instead: a few requests a day, for trying it out. Not in web pages. */ free?: boolean;
  /** Where unspent credits are kept (mode 600; whoever has the file can spend them). Default ~/.r0/sdk-credits.json; false: in memory only. */ creditsFile?: string | false;
  /** Where unspent credits are kept instead of a file, for web pages: `{ load, save }` around one text. Without it a web page keeps them in memory only. */ creditsStore?: CreditsStore;
  /** Spend existing credits and never buy: a list of credits (each is taken into creditsFile or creditsStore once), or true for the ones already there. */ credits?: string[] | true;
  /** Credits from somewhere else. */ tokens?: TokenSource;
  /** Refuse when a check only warns, too. */ strict?: boolean;
  /** Start each request with one line telling the model its own name (models often guess it wrong). Default off: your messages are sent as given. */ identityHint?: boolean;
  /** Base Sepolia node for reading token details when a pack is bought. */ rpc?: string;
  /** Base mainnet node for receipt anchors (since 2026-12-21), and for token details when network is 'base'. */ rpcBase?: string;
  /** Where privateKey or wallet pays: 'base-sepolia' (default, test USDC) or 'base' (real USDC on Base mainnet, only while
   *  r0 sells it; credits bought this way are kept apart and spent only with this setting). */ network?: 'base-sepolia' | 'base';
  /** Called after a credit pack was bought with x402: how many credits, and the Base Sepolia transaction when r0 names it. */
  onBuy?: (credits: number, tx?: string) => void;
  /** S1-dev: an invite code (r0i-...) for Shielded models. They are used only when a call names one ("shielded/..."); the
   *  model's provider reads what is sent, so personal data is swapped on this computer first. Verified stays the default. */
  shieldedInvite?: string;
  /** Where Shielded tickets are kept (mode 600). Default ~/.r0/sdk-shielded-tickets.json; false: in memory only. */
  shieldedTicketsFile?: string | false;
}
export interface CompletionParams extends Sampling { model?: string; messages: ChatMessage[] | { role: string; content?: unknown }[]; max_tokens?: number; max_completion_tokens?: number; /** The model's least thinking, as the app's Short thinking; only for models that list a level, else ignored. */ reasoning_effort?: 'none' | 'low'; stream?: boolean; stream_options?: { include_usage?: boolean } }
export interface R0Extra { verification: { state: string; provider: string; measurement?: string }; /** S1-dev: Shielded models only (not verified, not end-to-end); `swapped` counts what was swapped on this computer */ shielded?: { note: string; swapped: Record<string, number> }; /** missing for Shielded answers and messages with pictures (NIGHT-4i: said in index.d.ts too) */ receipt?: Receipt; receipt_note?: string; /** with response_format json_object or json_schema: whether the answer parses as JSON */ valid_json?: boolean }
export interface Completion { id: string; object: 'chat.completion'; created: number; model: string; choices: { index: 0; message: { role: 'assistant'; /** null when the model only called tools */ content: string | null; tool_calls?: ToolCall[]; reasoning_content?: string }; finish_reason: 'stop' | 'length' | 'tool_calls' }[]; usage?: Record<string, number>; r0: R0Extra }
export interface Chunk { id: string; object: 'chat.completion.chunk'; created: number; model: string; choices: { index: 0; delta: { role?: 'assistant'; content?: string; /** the model's thinking, when it sends any */ reasoning_content?: string; tool_calls?: ToolCallDelta[] }; finish_reason: null | 'stop' | 'length' | 'tool_calls' }[]; /** in a last chunk without choices, with stream_options.include_usage */ usage?: Record<string, number> | null; r0?: R0Extra }

/** `type`: invalid_request_error, r0_verification_failed (a check failed and nothing was sent) or r0_error. */
const NO_CREDITS_CODE = 'insufficient_credits';
export class R0Error extends Error {
  /** NIGHT-4n: a finer reason when r0 gives one: 'insufficient_credits' (no credits left: buy or claim more; status
   *  402), 'model_not_found' (status 404), 'aborted' / 'timeout' (NIGHT-4s: stopped by the caller's own signal),
   *  'free_credits_used_up' (NIGHT-4ae: the free tier is used up for today; status 429), 'rate_limited' (NIGHT-4am: too
   *  many requests from this address this minute, nothing sent; status 429, wait a minute and send again), 'stalled'
   *  (NIGHT-48c: the connection sent nothing for 75 s, before or during the answer; status 502 when it came before). */
  readonly code?: string;
  constructor(message: string, readonly type: string, readonly status?: number, code?: string) { super(message); this.name = 'R0Error'; if (code) this.code = code; }
}

/** Whatever goes wrong inside a check reaches the caller as an R0Error. */
/** NIGHT-4a: the free tier says "use a code or buy credits"; this says where that goes in the SDK (and the packages built on it). */
const FREE_SDK_HINT = ' To go on now, pass the `code` option (a credit code, r0c-...) or a wallet `privateKey` instead of `free: true` (test USDC on Base Sepolia; add `network: \'base\'` to pay real USDC on Base): https://docs.r0.computer/build.html#options';
// NIGHT-4ah: a model r0 does not list carries code 'model_not_found' (as documented above), from chat and models.verify alike
const wrap = <T>(p: Promise<T>): Promise<T> => p.catch((e) => {
  if (e instanceof R0Error) throw e;
  const m = plainError(e);
  throw /^model not offered: /.test(m) ? new R0Error(notListedText(e), 'invalid_request_error', 404, 'model_not_found') : new R0Error(m, 'r0_error');
});

/** A web page (or its worker), where requests carry the website's name. */
const inPage = () => !NODE && /^https?:$/.test((globalThis as any).location?.protocol ?? '');

/** NIGHT-4p: options a developer brings from the OpenAI client (apiKey, baseURL) or writes in another letter case
 *  (privatekey) were ignored without a word: `{ free: true, baseURL: 'http://localhost/api' }` quietly went to
 *  app.r0.computer, and `{ apiKey }` alone only heard "give exactly one of ...". Returns the sentence that names them,
 *  or ''. Other unknown keys stay allowed (packages built on the SDK pass their own). */
const OPTION_NAMES = ['api', 'code', 'credits', 'creditsFile', 'creditsStore', 'fetchImpl', 'free', 'identityHint', 'network', 'onBuy', 'onFreeLeft', 'privateKey', 'relayUrl', 'enclaveRelay', 'allowSimulatedRelay', 'rpc', 'rpcBase', 'shieldedInvite', 'shieldedTicketsFile', 'strict', 'tokens', 'wallet'];
const KEY_LIKE = /^(api[-_]?key|key|token|secret|bearer|authorization|organization|project)$/i, URL_LIKE = /^(base[-_]?url|url|endpoint|host|server|base[-_]?path|api[-_]?base|api[-_]?url)$/i;
export function optionHints(o: unknown): string {
  if (!o || typeof o !== 'object') return '';
  const out: string[] = [];
  for (const k of Object.keys(o)) {
    if (OPTION_NAMES.includes(k)) continue;
    const same = OPTION_NAMES.find((n) => n.toLowerCase() === k.toLowerCase().replace(/[-_]/g, ''));
    if (same) out.push(`"${k}" is not an option: did you mean ${same}?`);
    else if (KEY_LIKE.test(k)) out.push(`r0 has no API keys, so "${k}" is not used: pay with privateKey (a Base Sepolia test wallet key), a credit code (code: 'r0c-...'), or try it with free: true`);
    else if (URL_LIKE.test(k)) out.push(`"${k}" is not an option: the server address is api (default https://app.r0.computer/api, or your own gateway's address ending in /api)`);
  }
  return out.join('. ');
}

export class R0 {
  private handler?: Promise<(r: Request) => Promise<Response>>;
  private o: Omit<R0Options, 'privateKey'> & { privateKey?: `0x${string}` }; // privateKey normalised below
  constructor(o: R0Options) {
    // SDK-node: an old Node fails later in ways that read like an enclave or r0 fault; say what it is, once, here
    if (NODE && (typeof globalThis.fetch !== 'function' || typeof (globalThis as any).crypto?.getRandomValues !== 'function'))
      throw new R0Error(`This program runs on Node.js ${(globalThis as any).process.versions.node}, and @r0computer/sdk needs Node.js 22 or newer (this one has no ${typeof globalThis.fetch !== 'function' ? 'fetch' : 'Web Crypto'}). Nothing was sent. Update Node.js (https://nodejs.org) and run it again.`, 'r0_error', undefined, 'node_too_old');
    this.o = o as typeof this.o;
    // NIGHT-4t: api as developers write it: a trailing slash or /v1 (the OpenAI habit) is dropped; no http(s):// is named
    if (o && o.api !== undefined) {
      const a = typeof o.api === 'string' ? o.api.trim().replace(/\/+$/, '').replace(/\/v1$/, '') : '';
      if (!/^https?:\/\/[^/\s]+/i.test(a)) throw new R0Error(`api must be a full address starting with https:// (or http:// for your own machine), such as ${DEFAULT_API}; got ${JSON.stringify(String(o.api).slice(0, 80))}`, 'invalid_request_error');
      this.o = { ...o, api: a } as typeof this.o;
    }
    const misnamed = optionHints(o);
    if (!o || [o.privateKey, o.wallet, o.free, o.credits, o.tokens, o.code].filter(Boolean).length !== 1) throw new R0Error('give exactly one of privateKey, wallet, code, credits, tokens or free: true' + (misnamed ? `. ${misnamed}` : ''), 'invalid_request_error');
    if (misnamed) throw new R0Error(misnamed, 'invalid_request_error');
    if (o.free && inPage()) throw new R0Error("the free tier does not work in web pages (a website could use up its visitors' free credits); give a wallet or tokens", 'invalid_request_error');
    if (o.shieldedInvite !== undefined && (typeof o.shieldedInvite !== 'string' || !/^r0i-/i.test(pastedKey(o.shieldedInvite)))) throw new R0Error('shieldedInvite must be an invite code (r0i-...)', 'invalid_request_error');
    if (typeof o.creditsFile === 'string' && !NODE) throw new R0Error('creditsFile needs a file system; give creditsStore instead', 'invalid_request_error');
    if (o.credits && o.credits !== true && !(Array.isArray(o.credits) && o.credits.length && o.credits.every((x) => typeof x === 'string'))) throw new R0Error('credits must be a list of credits, or true for the ones already saved', 'invalid_request_error');
    if (o.network !== undefined && o.network !== 'base-sepolia' && o.network !== 'base') throw new R0Error("network must be 'base-sepolia' or 'base'", 'invalid_request_error');
    if (o.network !== undefined && !o.privateKey && !o.wallet) throw new R0Error('network applies to privateKey or wallet only (the wallet that pays for credits)', 'invalid_request_error');
    if (o.privateKey) {
      // NIGHT-53d: a key read from a file without .trim(), or copied with its quotes, is the same key
      const k = typeof o.privateKey === 'string' ? pastedKey(o.privateKey) : '';
      if (!HEX_KEY.test(k)) throw new R0Error(`privateKey must be 64 hex characters, with or without 0x; ${typeof o.privateKey === 'string' ? keyProblem(o.privateKey) : 'it is not a string'}`, 'invalid_request_error'); // never repeats the value
      this.o = { ...this.o, privateKey: (k.startsWith('0x') ? k : '0x' + k) as `0x${string}` };
    }
  }

  private async tokens(): Promise<TokenSource | undefined> {
    const { privateKey, wallet, free, credits, tokens, creditsFile, creditsStore, strict: _s, onBuy, identityHint: _ih, code, ...rest } = this.o;
    if (free) return undefined;
    if (tokens) return tokens;
    let pool = new TokenPool(creditsStore);
    if (!creditsStore && creditsFile !== false && NODE) {
      const [fs, path, os] = await Promise.all([import('node:fs'), import('node:path'), import('node:os')]);
      const file = creditsFile ?? path.join(os.homedir(), '.r0', 'sdk-credits.json');
      try { creditsDir(fs, file, path.dirname(file)); } catch (e: any) { throw new R0Error(e.message, 'invalid_request_error', 400, e.code); }
      pool = new TokenPool(file, fs);
    }
    if (credits) { if (credits !== true) pool.addNew(credits); return savedCredits({ ...rest, pool }); }
    if (code) return codeCredits({ ...rest, code, pool });
    return x402Credits({ ...rest, privateKey, wallet, pool, onBuy });
  }
  /** S1-dev: the pool of Shielded program tickets (their own file; whoever has it can spend them). */
  private async shieldedPool(): Promise<TokenPool> {
    const f = this.o.shieldedTicketsFile;
    if (f === false || !NODE || this.o.creditsStore) return new TokenPool();
    const [fs, path, os] = await Promise.all([import('node:fs'), import('node:path'), import('node:os')]);
    const file = f ?? path.join(os.homedir(), '.r0', 'sdk-shielded-tickets.json');
    try { creditsDir(fs, file, path.dirname(file)); } catch (e: any) { throw new R0Error(e.message, 'invalid_request_error', 400, e.code); }
    return new TokenPool(file, fs);
  }
  private src?: Promise<TokenSource | undefined>;
  private source() { return (this.src ??= this.tokens()); }
  /** NIGHT-4u: how many credits this client has on hand, so an app can show a balance or top up before a call fails
   *  with insufficient_credits. Read from the credits file or store (nothing is sent); null with free: true. A code is
   *  claimed at the first call, and privateKey or wallet buys a pack when the credits run out, so 0 is not an error. */
  readonly credits = { left: async (): Promise<number | null> => { const t = await this.source(); return t ? t.left() : null; } };
  private handle(r: Request): Promise<Response> {
    this.handler ??= Promise.all([this.source(), this.o.shieldedInvite ? this.shieldedPool() : undefined]).then(([tokens, shPool]) => {
      const { privateKey: _k, wallet: _w, free: _f, code: _code, credits: _cr, creditsFile: _c, creditsStore: _cs, rpc: _r, rpcBase: _rb, network: _n, tokens: _t, onBuy: _ob, identityHint: _ih, shieldedInvite, shieldedTicketsFile: _stf, ...rest } = this.o;
      return agentHandler({ ...rest, tokens, ...(shieldedInvite && shPool ? { shielded: { invite: pastedKey(shieldedInvite), pool: shPool } } : {}) });
    });
    return this.handler.then((h) => h(r));
  }

  private create(p: CompletionParams & { stream: true }, o?: { signal?: AbortSignal }): Promise<AsyncIterable<Chunk>>;
  private create(p: CompletionParams & { stream?: false }, o?: { signal?: AbortSignal }): Promise<Completion>;
  private async create(p: CompletionParams, o: { signal?: AbortSignal } = {}): Promise<Completion | AsyncIterable<Chunk>> {
    const stop = new AbortController();
    if (o.signal?.aborted) stop.abort(o.signal.reason); else o.signal?.addEventListener('abort', () => stop.abort(o.signal!.reason), { once: true });
    if (this.o.identityHint && typeof p.model === 'string' && !p.model.startsWith('shielded/') && Array.isArray(p.messages)) p = { ...p, messages: withIdentity(p.messages, identityLine({ name: p.model })) };
    const res = await this.handle(new Request('http://localhost/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(p), signal: stop.signal }));
    if (!p.stream || !res.ok) {
      const j: any = await res.json();
      if (!res.ok && o.signal?.aborted) throw stoppedError(o.signal, String(j.error?.message ?? ''));
      if (!res.ok) { const m = String(j.error?.message ?? 'failed'); throw new R0Error(res.status === 429 && this.o.free && /free credits/i.test(m) ? m + FREE_SDK_HINT : m, j.error?.type ?? 'r0_error', res.status, typeof j.error?.code === 'string' ? j.error.code : undefined); }
      return j as Completion;
    }
    return chunks(res.body!, stop, o.signal);
  }
  readonly chat = { completions: { create: this.create.bind(this) as R0['create'] } };

  readonly models = {
    /** Models whose enclave passed r0's own check. Your calls check again. */
    /** `{ shielded: true }` (S1-dev): the Shielded models instead, whose provider reads the text. Never mixed in. */
    list: async (p: { shielded?: boolean } = {}): Promise<{ object: 'list'; data: { id: string; object: 'model'; owned_by: string; r0: { credits: number; context: number; images: boolean } }[] }> => {
      const res = await wrap(this.handle(new Request('http://localhost/v1/models' + (p.shielded ? '?shielded=1' : '')))), j: any = await res.json();
      if (!res.ok) throw new R0Error(j.error?.message ?? 'failed', j.error?.type ?? 'r0_error', res.status, typeof j.error?.code === 'string' ? j.error.code : undefined);
      return j;
    },
    /** Fresh attestation of a model's enclave, checked in this process. Costs nothing and sends no text. */
    verify: (model: string) => wrap(verifyEnclave({ ...this.base(), model })),
  };
  /** PHALA-relay2: the enclave relay's check now (no message sent), with r0's delay contract lines: "Relay code last
   *  changed …", "New relay code is waiting. It can start on …". */
  readonly relay = { check: () => relayCheckNow(this.base()) };
  readonly receipts = {
    /** Signatures, conversation and the record on Base (Base Sepolia for receipts anchored until 2026-12-21). */
    verify: async (input: Receipt | string) => {
      // NIGHT-4x: receipts as developers have them: completion.r0.receipt, the text of a saved receipt file (or one line of
      // r0 endpoint's receipts.jsonl), or the app's "answer with proof" download (its receipt is checked)
      let r: any = input;
      if (typeof r === 'string') { try { r = JSON.parse(r.trim()); } catch { throw new R0Error('this text is not JSON: give completion.r0.receipt, or the text of a receipt file', 'invalid_request_error'); } }
      if (r?.kind === 'r0-answer-proof' && isReceipt(r.receipt)) r = r.receipt;
      // NIGHT-4al: a line of r0 endpoint's or r0 serve --receipts' file is { at, model, receipt }
      else if (r && typeof r === 'object' && !r.core && !r.kind && r.receipt && typeof r.receipt === 'object') r = r.receipt;
      else if (r?.kind === 'r0-chat-proof') throw new R0Error("this is a whole chat's audit file: check it with the command line (r0 verify FILE); receipts.verify takes one receipt, such as one of its answers[i].receipt", 'invalid_request_error');
      if (!isReceipt(r)) throw new R0Error('this is not an r0 receipt: give completion.r0.receipt (or the last stream chunk\'s r0.receipt), or the text of a receipt file', 'invalid_request_error');
      return wrap(verifyReceiptFile(r, { ...this.base(), rpc: this.o.rpc, rpcBase: this.o.rpcBase }));
    },
    /** A shared answer (link or file text), checked as the share page does; `opened` holds the text only if it passed. */
    verifyShare: (input: string) => wrap(verifyShare(input, { ...this.base(), rpc: this.o.rpc, rpcBase: this.o.rpcBase })),
    /** PHALA-shield: a Shielded record file ({ record, salt }): the forwarder's signature, its build in r0's key log, the
     *  record's hash in r0's batch on Base; with `question` (the exact messages sent, placeholders included) and
     *  `answer`, the two hashes too. Not a receipt: it does not prove which model wrote the answer. */
    verifyShieldedRecord: (input: string | { record: any; salt?: string }, options: { question?: { role: string; content: string }[]; answer?: string } = {}) => {
      let f: any = input;
      if (typeof f === 'string') { try { f = JSON.parse(f.trim()); } catch { throw new R0Error('this text is not JSON: give the text of a Shielded record file', 'invalid_request_error'); } }
      if (f?.record?.kind !== 'r0-shielded-record') throw new R0Error('this is not an r0 Shielded record file', 'invalid_request_error');
      return wrap(verifyShieldRecord(f, { ...this.base(), rpc: this.o.rpc, rpcBase: this.o.rpcBase, messages: options.question, answer: options.answer }));
    },
  };
  /** X402-live: r0's x402 shelf, paid from privateKey or wallet with Base Sepolia test USDC, or with network 'base' real
   *  USDC on Base only while r0 sells it there and its payee is pinned in this code (one payment per call, checked
   *  against the prices and r0's address pinned in this code before signing; settled only for a finished result). */
  readonly paid = {
    /** One machine check of a model's enclave on a nonce made here, verified here; `key` pins r0's check-key. */
    check: (model: string, p: { key?: string } = {}) => wrap((async () => (await import('./paidJobs.ts')).paidCheck({ ...this.payer('a paid check'), model, key: p.key }))()),
    /** A timestamp for one 32-byte hash made on your side (nothing else is sent); the proof follows the next batch (usually within a minute). */
    notary: (hash: string, p: { key?: string } = {}) => wrap((async () => (await import('./paidJobs.ts')).paidNotary({ ...this.payer('a timestamp'), hash, key: p.key }))()),
    /** A short report on one Base address: facts by code at one block, text by a Verified model, receipt checked here. */
    report: (address: string) => wrap((async () => (await import('./paidJobs.ts')).paidReport({ ...this.payer('a report'), address }))()),
  };
  private payer(what: string) {
    if (!this.o.privateKey && !this.o.wallet) throw new R0Error(`${what} is paid with x402: give privateKey or wallet (Base Sepolia test USDC). Nothing was paid`, 'invalid_request_error');
    return { ...this.base(), privateKey: this.o.privateKey, wallet: this.o.wallet, rpc: this.o.rpc, rpcBase: this.o.rpcBase, network: this.o.network };
  }
  private base(): Options { return { api: this.o.api ?? DEFAULT_API, fetchImpl: this.o.fetchImpl, relayUrl: this.o.relayUrl, plainOhttp: this.o.plainOhttp, tlsProbe: this.o.tlsProbe, enclaveRelay: this.o.enclaveRelay, allowSimulatedRelay: this.o.allowSimulatedRelay, enclaveTls: (this.o as any).enclaveTls, strict: this.o.strict }; }
}

/** The events of a streamed answer. Leaving the loop early stops the request. An error in the stream is thrown. */
/** NIGHT-4s: a call stopped by the caller's own signal (an AbortController, AbortSignal.timeout) is its own case: it was
 *  thrown as a 502 r0_error, which retry code takes for r0 being down and sends again. Now name 'AbortError' (the
 *  name fetch uses, still an R0Error), type 'aborted', no status, code 'timeout' for AbortSignal.timeout else 'aborted'. */
export function stoppedError(signal: AbortSignal, inner: string): R0Error {
  const timeout = (signal.reason as any)?.name === 'TimeoutError';
  const e = new R0Error(`${timeout ? 'stopped: your timeout signal ran out' : 'stopped by your abort signal'}; ${/nothing was sent/.test(inner) ? 'nothing was sent' : 'the request may have reached the model already'}`, 'aborted', undefined, timeout ? 'timeout' : 'aborted');
  e.name = 'AbortError';
  return e;
}

export async function* chunks(body: ReadableStream<Uint8Array>, stop: AbortController, signal?: AbortSignal): AsyncGenerator<Chunk> {
  const reader = body.getReader(), dec = new TextDecoder();
  let buf = '', done = false;
  try {
    while (!done) {
      const r = await reader.read();
      if (r.done) break;
      buf += dec.decode(r.value, { stream: true });
      for (let i; (i = buf.indexOf('\n\n')) >= 0;) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (!line.startsWith('data: ')) continue;
        // NIGHT-4s: once the caller's signal fired, the rest is not handed out as if the answer were whole (the
        // relay closed it with a finish chunk and [DONE], so a cut answer looked complete)
        if (signal?.aborted) { let inner = ''; try { inner = String(JSON.parse(line.slice(6)).error?.message ?? ''); } catch { /* [DONE] */ } throw stoppedError(signal, inner); }
        if (line === 'data: [DONE]') { done = true; break; }
        const j = JSON.parse(line.slice(6));
        if (j.error) throw new R0Error(j.error.message, j.error.type ?? 'r0_error', j.error.code === NO_CREDITS_CODE ? 402 : j.error.code === 'credits_file_not_writable' ? 400 : j.error.code === 'rate_limited' || j.error.code === 'free_credits_used_up' ? 429 : undefined, typeof j.error.code === 'string' ? j.error.code : undefined);
        yield j as Chunk;
      }
    }
    if (!done) throw signal?.aborted ? stoppedError(signal, '') : new R0Error('the answer ended early', 'r0_error');
  } finally {
    if (!done) { stop.abort(); reader.cancel().catch(() => {}); }
  }
}

/** r0 mail (MAIL LOCKED): the hardware check of the mail machine, used by the mail kit before the first byte */
export { verifyMailMachine, MAIL_APP } from './sdk.ts';
