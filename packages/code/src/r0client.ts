// r0 code: the model client on r0. Each request is checked and encrypted on this computer by @r0computer/sdk (the
// enclave check runs first; a failed check refuses to send). Verified models only, and only the ones that passed a
// live tool-call test (OC1, 2026-12-22).
import type { ModelClient, Reply } from './agent.ts';

/** Verified models that read a file with a tool and used the result in OC1's live test (21 of 25). Fastest first. */
export const CODING_MODELS = [
  'tinfoil/gpt-oss-120b', 'tinfoil/gemma4-31b', 'tinfoil/inkling-2-small', 'tinfoil/deepseek-v4-1-flash', 'tinfoil/glm-5-3', 'tinfoil/deepseek-v4-1-flash-1214',
  'Qwen/Qwen3.6-35B-A3B-FP8', 'z-ai/glm-5.3-flash', 'tinfoil/kimi-k3-1-pro', 'deepseek-ai/DeepSeek-V4.1-Flash-1214', 'deepseek-ai/DeepSeek-V4.1-Flash-1017', 'Qwen/Qwen3.8-27B', 'moonshotai/kimi-k3.1-pro',
  'chutes/thinkingmachines/Inkling-2-Mini-TEE', 'chutes/Qwen/Qwen3.8-27B-TEE', 'chutes/Qwen/Qwen4-35B-A3B-TEE', 'chutes/Qwen/Qwen3.6-27B-TEE', 'chutes/Qwen/Qwen3.5-27B-TEE', 'chutes/deepseek-ai/DeepSeek-V4.1-Flash-1214-TEE', 'chutes/zai-org/GLM-5.1-TEE', 'chutes/zai-org/GLM-5.2-TEE',
];
export const DEFAULT_MODEL = 'tinfoil/gpt-oss-120b';

/** The SDK client (an R0 instance from @r0computer/sdk). */
export interface R0Like {
  chat: { completions: { create(p: any, o?: { signal?: AbortSignal }): Promise<any> } };
  models: { list(): Promise<{ data: { id: string; r0: { credits: number; context: number } }[] }> };
}

export function r0Client(r0: R0Like, opts: { maxTokens?: number } = {}): ModelClient & { prices(): Promise<Record<string, number>> } {
  let prices: Promise<Record<string, number>> | undefined;
  const price = () => (prices ??= r0.models.list().then((l) => Object.fromEntries(l.data.map((m) => [m.id, m.r0.credits]))).catch(() => ({} as Record<string, number>)));
  return {
    prices: price,
    async complete(p, signal): Promise<Reply> {
      const c = await r0.chat.completions.create({ model: p.model, messages: p.messages, tools: p.tools, tool_choice: 'auto', max_tokens: opts.maxTokens ?? 4096 }, { signal });
      const m = c?.choices?.[0]?.message ?? {};
      return { content: m.content ?? null, tool_calls: m.tool_calls, verification: c?.r0?.verification && { state: c.r0.verification.state, provider: c.r0.verification.provider }, credits: (await price())[p.model] };
    },
  };
}
