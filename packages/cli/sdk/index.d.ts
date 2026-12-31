// Types of @r0computer/sdk. test/sdkTypes.test.ts checks them against the source.
export interface ToolCall { id: string; type: 'function'; function: { name: string; /** JSON text as the model wrote it: check it before use. */ arguments: string } }
export interface Tool { type: 'function'; function: { name: string; description?: string; parameters?: Record<string, unknown>; strict?: boolean } }
export type ChatMessage = TextMessage | { role: 'assistant'; content?: string | null; tool_calls: ToolCall[] } | { role: 'tool'; tool_call_id: string; content: string };
export interface TextMessage { role: 'system' | 'developer' | 'user' | 'assistant'; content: string | ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[] }
/** Where unspent credits are written down, as one text. Whoever can read it can spend them. */
export interface CreditsStore { load(): string | null | undefined; save(text: string): void }
/** A wallet that signs itself (a viem account fits). Asked once per pack of credits. */
export interface Payer { address: `0x${string}`; signTypedData(typedData: any): Promise<`0x${string}`> }
export interface TokenSource { take(n: number): Promise<string[]>; left(): number; failed?(tokens: string[], error: unknown): void }
export interface R0Options {
  /** Base Sepolia test wallet key: 64 hex characters, with or without 0x (as read from a file; spaces, a line end or quotes around it are dropped). Give exactly one of privateKey, wallet, code, credits, tokens or free. */ privateKey?: string;
  wallet?: Payer;
  /** The public free tier, for programs. Not in web pages. */ free?: boolean;
  /** With free: told how many free credits this address has left today, each time free credits are claimed. */ onFreeLeft?: (left: number) => void;
  /** A credit code from r0 (r0c-...): claimed once, at the first call, into creditsFile or creditsStore, then spent like bought credits. */ code?: string;
  /** Spend existing credits and never buy: a list (each is taken in once), or true for the ones already in creditsFile or creditsStore. */ credits?: string[] | true;
  tokens?: TokenSource;
  /** Refuse when a check only warns, too. */ strict?: boolean;
  /** Start each request with one line telling the model its own name (models often guess it wrong). Default off: your messages are sent as given. */ identityHint?: boolean;
  /** Default ~/.r0/sdk-credits.json; false: in memory only. */ creditsFile?: string | false;
  /** Instead of a file, for web pages. */ creditsStore?: CreditsStore;
  /** Someone else's relay. */ relayUrl?: string;
  /** The relay r0 deploys in an enclave at Phala Cloud, checked before the first request and every 10 minutes (once r0 offers it). */ enclaveRelay?: boolean;
  /** Base Sepolia node (payments; receipts anchored until 2026-12-21). */ rpc?: string;
  /** Base mainnet node (receipts anchored since 2026-12-21; token details when network is 'base'). */ rpcBase?: string;
  /** Where privateKey or wallet pays: 'base-sepolia' (default, test USDC) or 'base' (real USDC on Base mainnet, sold since 2026-12-26; those credits are kept apart and spent only with this setting). */ network?: 'base-sepolia' | 'base';
  /** Called after a credit pack was bought with privateKey or wallet: how many credits, and the payment's transaction when r0 names it (from SDK 0.3.43 in these types; the option itself is older). */ onBuy?: (credits: number, tx?: string) => void;
  api?: string;
  fetchImpl?: typeof fetch;
  /** An invite code (r0i-...) for Shielded models. Used only when a call names one ("shielded/..."): the model's provider reads what is sent, so personal data is swapped on this computer first. Verified stays the default. */ shieldedInvite?: string;
  /** Default ~/.r0/sdk-shielded-tickets.json; false: in memory only. */ shieldedTicketsFile?: string | false;
}
export interface Check { id: string; label: string; status: 'pass' | 'fail' | 'warn' | 'skip'; detail?: string; by: string; links?: { text: string; href: string }[] }
export interface Verification { state: 'verified' | 'degraded' | 'failed' | 'demo'; provider: string; model: string; nonce: string; verifiedAt: string; checks: Check[]; summary: string; identity?: { provider: string; model: string; teeType: string; measurement: string; host?: string; freshUntil?: string; gpuCount?: number } }
/** Holds the conversation: keep it private. */
export interface Receipt { core: Record<string, any>; receiptHash: string; r0: { signer: string; signature: string }; r0pq?: any; format?: 2; anchor?: any; salt?: string; content?: { messages: { role: string; content: string }[]; answer: string; reasoning?: string } }
/** Settings of a request. They travel inside the encrypted request; r0 does not see them. */
export interface Sampling { temperature?: number; top_p?: number; presence_penalty?: number; frequency_penalty?: number; seed?: number; stop?: string | string[];
  tools?: Tool[]; tool_choice?: 'none' | 'auto' | 'required' | { type: 'function'; function: { name: string } }; parallel_tool_calls?: boolean;
  response_format?: { type: 'text' | 'json_object' } | { type: 'json_schema'; json_schema: Record<string, unknown> } }
export interface CompletionParams extends Sampling { /** The cheapest model if left out. */ model?: string; messages: ChatMessage[]; max_tokens?: number; max_completion_tokens?: number; /** The model's least thinking, as the app's Short thinking; only for models that list a level, else ignored. */ reasoning_effort?: 'none' | 'low'; stream?: boolean; stream_options?: { include_usage?: boolean } }
export interface R0Extra { verification: { state: string; provider: string; measurement?: string }; /** Shielded models only: not verified, not end-to-end. `swapped` counts what was swapped on this computer, by kind. */ shielded?: { note: string; swapped: Record<string, number> }; /** The signed receipt. Missing for Shielded answers and for messages with pictures: check it before use. */ receipt?: Receipt; receipt_note?: string; /** With response_format json_object or json_schema: whether the answer parses as JSON. */ valid_json?: boolean }
export interface Completion { id: string; object: 'chat.completion'; created: number; model: string; choices: { index: 0; message: { role: 'assistant'; /** null when the model only called tools. */ content: string | null; tool_calls?: ToolCall[]; reasoning_content?: string }; finish_reason: 'stop' | 'length' | 'tool_calls' }[]; usage?: Record<string, number>; r0: R0Extra }
export interface Chunk { id: string; object: 'chat.completion.chunk'; created: number; model: string; choices: { index: 0; delta: { role?: 'assistant'; content?: string; /** The model's thinking, when it sends any. */ reasoning_content?: string; /** Pieces of tool calls; `index` says which call. */ tool_calls?: { index: number; id?: string; type?: 'function'; function?: { name?: string; arguments?: string } }[] }; finish_reason: null | 'stop' | 'length' | 'tool_calls' }[]; /** In a last chunk without choices, with stream_options.include_usage. */ usage?: Record<string, number> | null; r0?: R0Extra }
export interface Model { id: string; object: 'model'; owned_by: string; r0: { credits: number; context: number; images: boolean } }
export declare class R0Error extends Error {
  readonly type: string; readonly status?: number;
  /** A finer reason when r0 gives one: 'insufficient_credits' (no credits left; status 402), 'model_not_found' (404) 'free_credits_used_up' (429: the free tier is used up for today; pass a code or credits) or 'rate_limited' (429: too many requests from this address this minute, nothing was sent; wait a minute and send again); 'aborted' or 'timeout' (type 'aborted', name 'AbortError') for a call stopped by your own signal. */
  readonly code?: string;
  constructor(message: string, type: string, status?: number, code?: string);
}
export declare class R0 {
  constructor(options: R0Options);
  /** Credits on hand now, read from the credits file or store (nothing is sent); null with free: true. A code is claimed at the first call, and privateKey or wallet buys a pack when they run out (from SDK 0.3.43). */
  readonly credits: { left(): Promise<number | null> };
  readonly chat: { completions: {
    create(params: CompletionParams & { stream: true }, options?: { signal?: AbortSignal }): Promise<AsyncIterable<Chunk>>;
    create(params: CompletionParams & { stream?: false }, options?: { signal?: AbortSignal }): Promise<Completion>;
  } };
  readonly models: { /** `{ shielded: true }`: the Shielded models instead (never mixed in). */ list(options?: { shielded?: boolean }): Promise<{ object: 'list'; data: Model[] }>; verify(model: string): Promise<Verification> };
  /** The enclave relay's check now (from SDK 0.3.49; no message sent; once r0 offers it): its checks, and the lines from r0's delay contract on Base, "Relay code last changed …" and "New relay code is waiting. It can start on …" with the transaction and the compose diff. In Node it uses Phala's pass-through port and compares its own connection's TLS key with the one in the quote. */
  readonly relay: { check(): Promise<{ ok: boolean; lines: string[]; error?: string; check?: { checks: Check[]; summary: string; tlsKey?: string; delay?: { contract: string; lastChanged?: number; waiting: { hash: string; readyAt: number; tx?: string; source?: string }[]; changes: { what: string; readyAt: number }[] } } }> };
  readonly receipts: {
    /** A receipt object, the text of a receipt file, or the app's answer-with-proof download (its receipt is checked; from SDK 0.3.43 for text and downloads). */
    verify(receipt: Receipt | string): Promise<{ checks: Check[]; ok: boolean; explorer?: string }>;
    /** A shared answer (an app.r0.computer/#/s/ link or a shared file's text), checked as the share page does. `opened`
     *  holds the text only when the verdict allows it; `fromEnclave` is true when the enclave's signed reply opened to it. */
    verifyShare(input: string): Promise<SharedAnswerCheck>;
    /** A Shielded record file (from SDK 0.3.48; the sealed Shielded path is not running yet): the forwarder enclave's
     *  signature, its build in r0's key log and the record's hash on Base; with `question` (the exact messages sent,
     *  placeholders included) and `answer`, both hashes. It says the text went to the provider and the answer came back
     *  unchanged; it does not prove which model wrote the answer, and the provider read the text. `says` holds that
     *  sentence only when `ok`; for a failed record it says the record proves nothing about the answer. */
    verifyShieldedRecord(input: string | { record: Record<string, any>; salt?: string }, options?: { question?: { role: string; content: string }[]; answer?: string }): Promise<{ ok: boolean; checks: { id: string; label: string; status: 'pass' | 'fail' | 'warn' | 'skip'; detail?: string }[]; keyLogRead: boolean; anchor: { state: 'anchored' | 'pending' | 'unknown' | 'mismatch'; why?: string; tx?: string; time?: number; chainId?: number }; record: Record<string, any>; says: string; limits: string }>;
  };
  /** r0's x402 shelf on the Base Sepolia test network (test USDC; with network 'base', real USDC on Base, sold since
   *  2026-12-26, to the payee pinned in the SDK), paid from privateKey or wallet: one payment per
   *  call, checked against the prices and r0's address pinned in the SDK before signing, settled only for a finished
   *  result. Each result is checked here; `payment.tx` is the settlement on Base Sepolia. */
  readonly paid: {
    /** One machine check of a model's enclave on a nonce made here ($0.01); `key` pins r0's check-key from the key log. */
    check(model: string, options?: { key?: string }): Promise<{ result: any; verdict: { ok: boolean; signature: boolean; consistent: boolean; mismatches: string[]; key: string; keyPinned?: boolean }; payment: PaidPayment }>;
    /** A timestamp for one 32-byte hash made on your side ($0.01); its Merkle proof and transaction follow after the next batch (usually within a minute). */
    notary(hash: string, options?: { key?: string }): Promise<{ result: { note: Record<string, any>; signature: Record<string, string> }; status: { hash: string; outcome: { state: 'anchored' | 'pending' | 'unknown' | 'mismatch'; why?: string; tx?: string; time?: number }; noteValid?: boolean; key?: string }; payment: PaidPayment }>;
    /** A short report on one Base address ($0.05): facts by code at one block, text by a Verified model, its receipt checked here. */
    report(address: string): Promise<{ result: { report: { facts: Record<string, any>; text: string; model: string; provider: string; limits: string }; receipt: Receipt }; verdict: { ok: boolean; match: { ok: boolean; why: string[] }; receipt: { ok: boolean; checks: Check[] } }; payment: PaidPayment }>;
  };
}
export interface PaidPayment { network: 'eip155:84532' | 'eip155:8453'; testNetwork: boolean; tx?: string }

export interface SharedAnswerCheck {
  verdict: 'verified' | 'partly' | 'demo' | 'failed' | 'unchecked'; why: string; ok: boolean; checks: Check[]; fromEnclave: boolean;
  mode: 'answer' | 'qa'; model: string; provider: string; answeredAt: string;
  opened?: { question?: string; answer: string; hidden: { system: number; user: number; assistant: number; tool: number }; uses: string[] };
}

/** r0 mail: the hardware check of the mail machine (Intel TDX quote, no debug, report data, boot log, measured code hash, app contract on Base). */
export interface MailMachineCheck { ok: boolean; why?: string; steps: { what: string; ok: boolean; detail?: string }[] }
export declare const MAIL_APP: { contract: string; chainId: number; rpc: string };
export declare function verifyMailMachine(doc: unknown, nonce: string, expectedReportData: string, o?: { app?: { contract: string; rpc: string }; now?: number }): Promise<MailMachineCheck>;
