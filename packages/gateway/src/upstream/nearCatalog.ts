// NEAR AI Cloud model catalog: every page of /v1/model/list, screened by r0's rules before any attestation is asked
// for. Screening only removes models; a model is offered only after the full attestation check passes (near.ts).
import { nameFromWeights } from './modelName.ts';
import { refusedReason } from '../../../attest/src/modelPolicy.ts';
import type { ModelInfo, ImageModelInfo } from './types.ts';

export interface CatalogEntry {
  id: string;
  name: string;
  context: number;
  maxOutput: number;
  inputs: string[];
  outputs: string[];
  /** USD per token */
  inPrice: number;
  outPrice: number;
  /** USD per image (image models only) */
  imagePrice?: number;
  attestationSupported: boolean;
  providerType: string;
  ownedBy?: string;
}

const usd = (p: any): number => (p && typeof p.amount === 'number' ? p.amount * 10 ** -(typeof p.scale === 'number' ? p.scale : 9) : 0);

export function parseCatalogEntry(m: any): CatalogEntry | undefined {
  if (!m || typeof m.modelId !== 'string') return undefined;
  const md = m.metadata ?? {};
  const a = md.architecture ?? {};
  const strs = (x: any) => (Array.isArray(x) ? x.filter((y) => typeof y === 'string') : []);
  return {
    id: m.modelId, name: typeof md.modelDisplayName === 'string' ? md.modelDisplayName : m.modelId,
    context: Number(md.contextLength) || 0, maxOutput: Number(md.maxOutputLength) || 0,
    inputs: strs(a.inputModalities), outputs: strs(a.outputModalities),
    inPrice: usd(m.inputCostPerToken), outPrice: usd(m.outputCostPerToken), ...(m.costPerImage ? { imagePrice: usd(m.costPerImage) } : {}),
    attestationSupported: md.attestationSupported === true, providerType: String(md.providerType ?? ''), ownedBy: md.ownedBy,
  };
}

/** Reads every page of the catalog. Throws if any page cannot be read, the pages end before the stated total, or
 *  the catalog is empty. */
export async function fetchCatalog(fetchImpl: typeof fetch, base: string): Promise<CatalogEntry[]> {
  const out: CatalogEntry[] = [];
  const seen = new Set<string>();
  for (let offset = 0, page = 0; page < 50; page++) {
    const r = await fetchImpl(`${base}/v1/model/list?limit=100&offset=${offset}`, { signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`model list returned ${r.status}`);
    const j: any = await r.json();
    // A page without a model list, or one that ends before the stated total, is an unreadable catalog, not a shorter
    // one: the models it leaves out must not be delisted for it (the caller keeps the last list).
    if (!Array.isArray(j?.models)) throw new Error('model list page without models');
    const models: any[] = j.models;
    for (const m of models) { const e = parseCatalogEntry(m); if (e && !seen.has(e.id)) { seen.add(e.id); out.push(e); } }
    offset += models.length;
    const total = typeof j?.total === 'number' ? j.total : undefined;
    if (!models.length && total !== undefined && offset < total) throw new Error(`model list ended at ${offset} of ${total}`);
    if (!models.length || (total !== undefined ? offset >= total : models.length < 100)) break;
  }
  if (!out.length) throw new Error('model list is empty');
  return out;
}

export type ModelKind = 'chat' | 'chat, reads images' | 'image generation' | 'speech to text' | 'embedding' | 'reranker' | 'classifier' | 'other';

export function kindOf(e: CatalogEntry): ModelKind {
  if (/embedding/i.test(e.id) || e.outputs.includes('embedding')) return 'embedding';
  if (/rerank/i.test(e.id)) return 'reranker';
  if (/privacy-filter|guard|moderation|classifier/i.test(e.id)) return 'classifier';
  if (e.outputs.includes('image')) return 'image generation';
  if (e.inputs.includes('audio') || /whisper/i.test(e.id)) return 'speech to text';
  if (e.outputs.length && e.outputs.every((o) => o === 'text') && e.inputs.includes('text')) return e.inputs.includes('image') ? 'chat, reads images' : 'chat';
  return 'other';
}

/** Why this catalog entry is not even checked, or undefined if it is a chat candidate. */
export function screen(e: CatalogEntry): string | undefined {
  // Every rule here only removes models, and nothing is fetched for a removed model, so the order only picks the reason shown.
  const k = kindOf(e);
  if (k !== 'chat' && k !== 'chat, reads images') return `not a chat model (${k})`;
  const refused = refusedReason(e.id);
  if (refused) return refused;
  if (e.providerType === 'external') return 'proxied to a third-party API: runs outside any enclave r0 can check';
  if (!e.attestationSupported) return 'the provider offers no attestation for it';
  return undefined;
}

/** P6g: why an image generation entry is not checked, or undefined if it is a candidate. Same rules as chat. */
export function screenImage(e: CatalogEntry): string | undefined {
  if (kindOf(e) !== 'image generation') return `not an image model (${kindOf(e)})`;
  const refused = refusedReason(e.id);
  if (refused) return refused;
  if (e.providerType === 'external') return 'proxied to a third-party API: runs outside any enclave r0 can check';
  if (!e.attestationSupported) return 'the provider offers no attestation for it';
  if (!(e.imagePrice! > 0)) return 'no per-image price published';
  return undefined;
}

/** Credits per image from the provider's per-image price, rounded up. */
export function creditsPerImage(usdPerImage: number): number { return Math.max(1, Math.ceil(usdPerImage / CREDIT_USD - 1e-9)); }

export const IMAGE_SIZES = ['1024x1024', '768x1024', '1024x768', '512x512'];

export function toImageModelInfo(e: CatalogEntry, provider: string, checkedAt?: string): ImageModelInfo {
  return {
    id: e.id, name: e.name, provider, credits: creditsPerImage(e.imagePrice ?? 0), task: 'image', e2ee: 'near-v4', sizes: IMAGE_SIZES,
    ...(/^[\w.-]+\/[\w.-]+$/.test(e.id) ? { weights: e.id } : {}), ...(checkedAt ? { checkedAt } : {}),
  };
}

/** Per-message prices r0 already published; kept so a catalog read does not change them. */
const KEPT_CREDITS: Record<string, number> = {
  'Qwen/Qwen3.8-27B': 2, 'deepseek-ai/DeepSeek-V4.1-Flash-1214': 3, 'deepseek-ai/DeepSeek-V4.1-Flash-1017': 3,
  'z-ai/glm-5.3-flash': 2, 'Qwen/Qwen3.6-35B-A3B-FP8': 1,
};
const CREDIT_USD = 0.001;
/** U-effort3 (live, 2026-12-23): NEAR models that think clearly less at reasoning_effort "low" (a primes question:
 *  Kimi K3.1 Pro 171 -> 40 reasoning words, GLM 5.3 Flash 217 -> 16, DeepSeek V4.1 Flash 65 -> 36). Qwen3.8 thought
 *  more, so Qwen models are not listed. Only these get the app's Quick setting. */
/** U-speed2 (live, 2026-12-23, research/u-speed.md): the least thinking each NEAR model takes, and measured faster.
 *  "Why is the sky blue? Two sentences", first answer word after send: Qwen3.6 35B 2.0-2.5 s -> 0.3 s at "none",
 *  Qwen3.8 27B 5.4 -> 0.5 s, DeepSeek V4.1 Flash 1017 2.5 -> 0.9 s, 1214 1.1 -> 0.4 s, Kimi K3.1 Pro 5.4 -> 0.5 s,
 *  each with an answer of the same length. GLM 5.3 Flash was overloaded at NEAR that day; "low" measured faster in
 *  U-effort3, so it keeps "low". The app asks for this level by default (Short thinking) unless the user asks the
 *  model to think longer. Models not listed here are sent no level. */
export const NEAR_QUICK: Record<string, 'none' | 'low'> = {
  'Qwen/Qwen3.6-35B-A3B-FP8': 'none', 'Qwen/Qwen3.8-27B': 'none',
  'deepseek-ai/DeepSeek-V4.1-Flash-1017': 'none', 'deepseek-ai/DeepSeek-V4.1-Flash-1214': 'none',
  'moonshotai/kimi-k3.1-pro': 'none', 'z-ai/glm-5.3-flash': 'low',
};
/** The thinking marks of a NEAR model (every listed one measured faster, so each is also quickAuto). */
export function nearQuick(id: string): { quick?: 'none' | 'low'; quickAuto?: true } {
  const q = Object.hasOwn(NEAR_QUICK, id) ? NEAR_QUICK[id] : undefined;
  return q ? { quick: q, quickAuto: true } : {};
}
/** Credits per message from the provider's token prices: a message of 2,000 tokens in and 1,500 out, rounded up. */
export function creditsFromPrices(inPrice: number, outPrice: number): number {
  return Math.max(1, Math.ceil((2000 * inPrice + 1500 * outPrice) / CREDIT_USD - 1e-9));
}
/** Credits per extra 64 KiB of request: about 16,384 input tokens, rounded up. */
export function creditsPer64kFromPrice(inPrice: number): number {
  return Math.max(1, Math.ceil((16384 * inPrice) / CREDIT_USD - 1e-9));
}

const FAMILY: Record<string, string> = { qwen: 'Qwen', 'deepseek-ai': 'DeepSeek', 'z-ai': 'GLM', 'zai-org': 'GLM', moonshotai: 'Kimi', 'meta-llama': 'Llama', mistralai: 'Mistral', google: 'Gemma', openai: 'gpt-oss', thinkingmachines: 'Inkling' };
export function familyOf(id: string): string {
  const p = id.includes('/') ? id.slice(0, id.indexOf('/')) : id;
  return FAMILY[p.toLowerCase()] ?? p;
}

/** Output tokens r0 allows per answer (the gateway's event counter is sized for this). */
export const MAX_OUTPUT = 4096;

export function toModelInfo(e: CatalogEntry, provider: string, checkedAt?: string): ModelInfo {
  return {
    id: e.id, name: nameFromWeights(e.id) ?? e.name, provider,
    credits: KEPT_CREDITS[e.id] ?? creditsFromPrices(e.inPrice, e.outPrice),
    creditsPer64k: creditsPer64kFromPrice(e.inPrice),
    context: e.context || 32768, maxOutput: Math.min(MAX_OUTPUT, e.maxOutput || MAX_OUTPUT),
    images: e.inputs.includes('image') || undefined, family: familyOf(e.id),
    ...(/^[\w.-]+\/[\w.-]+$/.test(e.id) ? { weights: e.id } : {}), ...(checkedAt ? { checkedAt } : {}),
    ...nearQuick(e.id),
  };
}
