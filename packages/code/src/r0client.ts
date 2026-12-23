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

/** S1-dev: Shielded models (only with R0_SHIELDED_INVITE, only when picked by name). The model's provider reads what is
 *  sent: the code, the files r0 code reads and the command output. */
export const SHIELDED_PREFIX = 'shielded/';
export const isShielded = (m: string) => m.startsWith(SHIELDED_PREFIX);
export const SHIELDED_WARNING = `Shielded: the model's provider reads this. With a Shielded model, the provider of that model reads everything r0 code
sends: your question, the code and files it reads, and the output of commands. It is not checked in hardware and not
end-to-end encrypted; r0's servers pass it on without keeping it, the provider is asked for zero data retention.
Before sending, this computer swaps e-mail addresses, phone numbers, card and account numbers, keys and seed phrases,
and names, companies, addresses and dates of birth that follow words like "my name is" or "address:" for placeholders,
and puts them back in the answers and in file changes. Not swapped: names without such a word, identifiers in code
(function, variable, file and folder names), comments and everything else that does not look personal.
Files that usually hold secrets (.env, keys, credentials) are still read only after your yes.
Verified models (the default) need none of this.`;

/** The SDK client (an R0 instance from @r0computer/sdk). */
export interface R0Like {
  chat: { completions: { create(p: any, o?: { signal?: AbortSignal }): Promise<any> } };
  models: { list(p?: { shielded?: boolean }): Promise<{ data: { id: string; r0: { credits?: number; context: number; tools?: boolean } }[] }> };
}

export function r0Client(r0: R0Like, opts: { maxTokens?: number } = {}): ModelClient & { prices(): Promise<Record<string, number>>; shielded(): Promise<string[]> } {
  let prices: Promise<Record<string, number>> | undefined;
  const price = () => (prices ??= r0.models.list().then((l) => Object.fromEntries(l.data.map((m) => [m.id, m.r0.credits ?? 0]))).catch(() => ({} as Record<string, number>)));
  return {
    prices: price,
    /** S1-dev: Shielded models that take tools (r0 code needs them), when an invite is set */
    async shielded(): Promise<string[]> { try { return (await r0.models.list({ shielded: true })).data.filter((m) => m.r0.tools).map((m) => m.id); } catch { return []; } },
    async complete(p, signal): Promise<Reply> {
      const c = await r0.chat.completions.create({ model: p.model, messages: p.messages, tools: p.tools, tool_choice: 'auto', max_tokens: opts.maxTokens ?? 4096 }, { signal });
      const m = c?.choices?.[0]?.message ?? {};
      return { content: m.content ?? null, tool_calls: m.tool_calls, verification: c?.r0?.verification && { state: c.r0.verification.state, provider: c.r0.verification.provider }, credits: isShielded(p.model) ? 0 : (await price())[p.model] };
    },
  };
}
