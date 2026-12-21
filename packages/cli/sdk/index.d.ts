// Types of @r0computer/sdk. test/sdkTypes.test.ts checks them against the source.
export interface ChatMessage { role: 'system' | 'developer' | 'user' | 'assistant'; content: string | ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[] }
/** Where unspent credits are written down, as one text. Whoever can read it can spend them. */
export interface CreditsStore { load(): string | null | undefined; save(text: string): void }
/** A wallet that signs itself (a viem account fits). Asked once per pack of credits. */
export interface Payer { address: `0x${string}`; signTypedData(typedData: any): Promise<`0x${string}`> }
export interface TokenSource { take(n: number): Promise<string[]>; left(): number; failed?(tokens: string[], error: unknown): void }
export interface R0Options {
  /** Base Sepolia test wallet key. Give exactly one of privateKey, wallet, tokens or free. */ privateKey?: `0x${string}`;
  wallet?: Payer;
  /** The public free tier, for programs. Not in web pages. */ free?: boolean;
  tokens?: TokenSource;
  /** Refuse when a check only warns, too. */ strict?: boolean;
  /** Default ~/.r0/sdk-credits.json; false: in memory only. */ creditsFile?: string | false;
  /** Instead of a file, for web pages. */ creditsStore?: CreditsStore;
  /** Someone else's relay. */ relayUrl?: string;
  /** Base Sepolia node. */ rpc?: string;
  api?: string;
  fetchImpl?: typeof fetch;
}
export interface Check { id: string; label: string; status: 'pass' | 'fail' | 'warn' | 'skip'; detail?: string; by: string; links?: { text: string; href: string }[] }
export interface Verification { state: 'verified' | 'degraded' | 'failed' | 'demo'; provider: string; model: string; nonce: string; verifiedAt: string; checks: Check[]; summary: string; identity?: { provider: string; model: string; teeType: string; measurement: string; host?: string; freshUntil?: string; gpuCount?: number } }
/** Holds the conversation: keep it private. */
export interface Receipt { core: Record<string, any>; receiptHash: string; r0: { signer: string; signature: string }; r0pq?: any; format?: 2; anchor?: any; salt?: string; content?: { messages: { role: string; content: string }[]; answer: string; reasoning?: string } }
/** Settings of a request. They travel inside the encrypted request; r0 does not see them. */
export interface Sampling { temperature?: number; top_p?: number; presence_penalty?: number; frequency_penalty?: number; seed?: number; stop?: string | string[] }
export interface CompletionParams extends Sampling { /** The cheapest model if left out. */ model?: string; messages: ChatMessage[]; max_tokens?: number; max_completion_tokens?: number; stream?: boolean; stream_options?: { include_usage?: boolean } }
export interface R0Extra { verification: { state: string; provider: string; measurement?: string }; receipt?: Receipt; receipt_note?: string }
export interface Completion { id: string; object: 'chat.completion'; created: number; model: string; choices: { index: 0; message: { role: 'assistant'; content: string; reasoning_content?: string }; finish_reason: 'stop' | 'length' }[]; usage?: Record<string, number>; r0: R0Extra }
export interface Chunk { id: string; object: 'chat.completion.chunk'; created: number; model: string; choices: { index: 0; delta: { role?: 'assistant'; content?: string; /** The model's thinking, when it sends any. */ reasoning_content?: string }; finish_reason: null | 'stop' | 'length' }[]; /** In a last chunk without choices, with stream_options.include_usage. */ usage?: Record<string, number> | null; r0?: R0Extra }
export interface Model { id: string; object: 'model'; owned_by: string; r0: { credits: number; context: number; images: boolean } }
export declare class R0Error extends Error {
  readonly type: string; readonly status?: number;
  constructor(message: string, type: string, status?: number);
}
export declare class R0 {
  constructor(options: R0Options);
  readonly chat: { completions: {
    create(params: CompletionParams & { stream: true }, options?: { signal?: AbortSignal }): Promise<AsyncIterable<Chunk>>;
    create(params: CompletionParams & { stream?: false }, options?: { signal?: AbortSignal }): Promise<Completion>;
  } };
  readonly models: { list(): Promise<{ object: 'list'; data: Model[] }>; verify(model: string): Promise<Verification> };
  readonly receipts: { verify(receipt: Receipt): Promise<{ checks: Check[]; ok: boolean; explorer?: string }> };
}
