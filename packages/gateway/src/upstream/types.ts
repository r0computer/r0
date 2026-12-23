export interface ModelInfo {
  id: string;            // provider model id
  name: string;          // display name
  provider: string;
  credits: number;       // credits per message
  context: number;
  maxOutput: number;
  note?: string;
  /** Open-weights identifier (e.g. Hugging Face id). Models with the same weights at two providers can stand in for each other. */
  weights?: string;
  /** How the browser encrypts to the enclave: NEAR E2EE v4 (default) or EHBP (HPKE, hybrid post-quantum preferred). */
  e2ee?: 'near-v4' | 'ehbp' | 'chutes-v1';
  /** Extra credits per started 64 KiB of encrypted request beyond the first 64 KiB (default 1); covers documents. */
  creditsPer64k?: number;
  /** Takes images as input (from the provider's catalog). */
  images?: boolean;
  /** U-inkling2: the provider marks the model experimental (it may change or answer less reliably); the picker says so. */
  experimental?: boolean;
  /** U-websearch: extra credits for a message with web search; absent when the model has none (or today's searches are used up). */
  webSearch?: number;
  /** U-effort: the least thinking the provider lists for this model (none, else low); absent when it lists neither. */
  quick?: 'none' | 'low';
  /** U-speed2: the app asks for `quick` by default on every message (measured faster on this model). */
  quickAuto?: boolean;
  /** Model family for grouping in the picker (the publisher, e.g. "Qwen"). */
  family?: string;
  /** When the gateway's own full attestation check last passed for this model (ISO time). */
  checkedAt?: string;
  /** P3c: that check passed only partly (with r0's AMD advisory floor warning); the app says so. */
  checkedPartly?: boolean;
}

/** P6f: a non-chat model reached with a sealed (EHBP) body, e.g. speech to text. Kept apart from chat models, so
 *  pickers, Compare and the agent APIs never offer it as a chat model. */
export interface AudioModelInfo {
  id: string; name: string; provider: string;
  /** flat credits per request (the provider prices per request; the gateway cannot see sealed usage) */
  credits: number;
  /** transcribe: multipart audio in, JSON text out. speak (P6h): JSON text in, WAV out. */
  task: 'transcribe' | 'speak';
  /** largest audio file the app may send (the sealed request must stay under the gateway's body limit) */
  maxBytes: number;
  /** speak: preset voices the model takes, the first is the default */
  voices?: string[];
  /** speak: most characters per request (longer text is sent in parts, each a request) */
  maxChars?: number;
  e2ee: 'ehbp';
  weights?: string;
}
/** P6g: an image generation model reached with a NEAR E2EE v4 envelope (prompt in, PNG out, both sealed). Kept apart
 *  from chat models like AudioModelInfo. */
export interface ImageModelInfo {
  id: string; name: string; provider: string;
  /** flat credits per image (the provider prices per image) */
  credits: number;
  task: 'image';
  e2ee: 'near-v4';
  /** sizes the app may ask for, e.g. 1024x1024 */
  sizes: string[];
  weights?: string;
  checkedAt?: string;
}
export interface UpstreamReply { status: number; body: Uint8Array; contentType: string; headers?: Record<string, string> }

export interface ProviderInfo {
  id: string; name: string;
  /** live: answering with a provider key; demo: simulated; attest-only: attestation is public and checkable, answers need a key. */
  status: 'live' | 'demo' | 'attest-only';
  models: number;
}

export interface UpstreamStream { status: number; contentType: string; stream: AsyncIterable<Uint8Array>; headers?: Record<string, string>; /** once the stream ended: web searches the provider charged for; undefined when it did not say */ searches?(): number | undefined }

export interface Upstream {
  name: string;
  mode: 'demo' | 'live';
  models(): ModelInfo[];
  /** raw attestation report for the browser to verify (gateway does not interpret it). `batch`: the
   *  asker can check a report shared with other devices (attest/nonceBatch.ts) */
  report(model: string, nonce: string, o?: { batch?: boolean }): Promise<{ status: number; body: Uint8Array; contentType: string }>;
  /** forwards an end-to-end encrypted (NEAR E2EE v4) request envelope; returns the encrypted SSE stream */
  /** enclave signature for a finished chat id (NEAR /v1/signature) */
  signature?(chatId: string, model: string): Promise<{ status: number; body: Uint8Array; contentType: string }>;
  chat(model: string, e2eeHeaders: Record<string, string>, envelope: Uint8Array): Promise<UpstreamStream>;
  /** Providers behind this upstream, for /config and the status page. */
  providers?(): ProviderInfo[];
  /** Attestation for a provider by id, even when none of its models is offered (public attestation, no key needed). */
  providerReport?(provider: string, nonce: string): Promise<{ status: number; body: Uint8Array; contentType: string } | undefined>;
  /** P6f: non-chat (audio) models and their sealed request. */
  audioModels?(): AudioModelInfo[];
  audio?(model: string, headers: Record<string, string>, body: Uint8Array): Promise<UpstreamReply>;
  /** P6g: image generation models and their sealed (E2EE v4) request; the reply is one sealed JSON object. */
  imageModels?(): ImageModelInfo[];
  image?(model: string, e2eeHeaders: Record<string, string>, envelope: Uint8Array): Promise<UpstreamReply>;
}
