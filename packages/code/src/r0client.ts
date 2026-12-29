// r0 code: the model client on r0. Each request is checked and encrypted on this computer by @r0computer/sdk (the
// enclave check runs first; a failed check refuses to send). Verified models only, and only the ones that passed a
// live tool-call test (OC1, 2026-12-22).
import fs from 'node:fs';
import type { ModelClient, Reply } from './agent.ts';
import { parseChecked, receiptWithoutText, type FullCheck, type RequestCheck } from './proof.ts';

/** Credits saved in the credits file (r0 SDK format: { tokens: [...] }); 0 when there is no file. */
export function savedCount(file: string): number {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(j?.tokens) ? j.tokens.length : 0; } catch { return 0; }
}

/** Verified models that read a file with a tool and used the result in OC1's live test (21 of 25). Fastest first. */
export const CODING_MODELS = [
  'tinfoil/gpt-oss-120b', 'tinfoil/gemma4-31b', 'tinfoil/inkling-2-small', 'tinfoil/deepseek-v4-1-flash', 'tinfoil/glm-5-3', 'tinfoil/deepseek-v4-1-flash-1214',
  'Qwen/Qwen3.6-35B-A3B-FP8', 'z-ai/glm-5.3-flash', 'tinfoil/kimi-k3-1-pro', 'deepseek-ai/DeepSeek-V4.1-Flash-1214', 'deepseek-ai/DeepSeek-V4.1-Flash-1017', 'Qwen/Qwen3.8-27B', 'moonshotai/kimi-k3.1-pro',
  'chutes/thinkingmachines/Inkling-2-Mini-TEE', 'chutes/Qwen/Qwen3.8-27B-TEE', 'chutes/Qwen/Qwen4-35B-A3B-TEE', 'chutes/Qwen/Qwen3.6-27B-TEE', 'chutes/Qwen/Qwen3.5-27B-TEE', 'chutes/deepseek-ai/DeepSeek-V4.1-Flash-1214-TEE', 'chutes/zai-org/GLM-5.1-TEE', 'chutes/zai-org/GLM-5.2-TEE',
];
/** C-launch: a model whose enclave check fully passes today (Tinfoil's AMD machines show 'partly verified' until AMD-SB-3059 is fixed there). */
export const DEFAULT_MODEL = 'Qwen/Qwen3.6-35B-A3B-FP8';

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

/** The start check: state and provider; `full` holds every check with its values (CODE-proof). */
export interface VerifyResult { state: string; provider: string; reason?: string; verifiedAt?: string; full?: FullCheck }

/** CODE-proof: the check the SDK ran before this request, from the reply (its receipt has each check's outcome and
 *  the time of the check). Undefined when the reply says nothing about a check. */
export function requestCheck(r0x: any): RequestCheck | undefined {
  const v = r0x?.verification;
  if (!v || typeof v.state !== 'string') return undefined;
  const core = r0x.receipt?.core, ch = core?.checked;
  return { state: v.state, provider: String(v.provider ?? ''), measurement: v.measurement ?? core?.measurement, ...(core ? { verifiedAt: core.verifiedAt, answeredAt: core.answeredAt, quoteHash: core.quoteHash || undefined, receiptHash: r0x.receipt.receiptHash } : { answeredAt: new Date().toISOString() }),
    ...(parseChecked(ch?.checks) ? { checks: parseChecked(ch.checks) } : {}), ...(ch?.keyLog ? { keyLog: ch.keyLog } : {}), ...(ch?.engine ? { engine: ch.engine } : {}), ...(r0x.receipt ? { receipt: receiptWithoutText(r0x.receipt) } : {}) };
}

/** The SDK client (an R0 instance from @r0computer/sdk). */
export interface R0Like {
  chat: { completions: { create(p: any, o?: { signal?: AbortSignal }): Promise<any> } };
  models: { list(p?: { shielded?: boolean }): Promise<{ data: { id: string; r0: { credits?: number; context: number; tools?: boolean } }[] }>; verify?(model: string): Promise<{ state: string; provider?: string; model?: string; verifiedAt?: string; checks?: { status: string; label?: string; id?: string; detail?: string; by?: string }[]; identity?: { measurement?: string; teeType?: string } }> };
}

export function r0Client(r0: R0Like, opts: { maxTokens?: number } = {}): ModelClient & { context(model: string): Promise<{ context?: number; maxOutput: number }>; prices(): Promise<Record<string, number>>; shielded(): Promise<string[]>; listed(): Promise<string[] | undefined>; verify(model: string): Promise<VerifyResult> } {
  let prices: Promise<Record<string, number>> | undefined;
  const price = () => (prices ??= r0.models.list().then((l) => Object.fromEntries(l.data.map((m) => [m.id, m.r0.credits ?? 0]))).catch(() => ({} as Record<string, number>)));
  // NIGHT-3h: each model's context, for fitting a long conversation (Verified list, and Shielded when it is offered)
  let ctx: Promise<Record<string, number>> | undefined;
  const contexts = () => (ctx ??= Promise.all([r0.models.list().catch(() => ({ data: [] })), r0.models.list({ shielded: true }).catch(() => ({ data: [] }))])
    .then(([a, b]) => Object.fromEntries([...a.data, ...b.data].filter((m) => Number(m.r0?.context) > 0).map((m) => [m.id, Number(m.r0.context)]))));
  return {
    prices: price,
    async context(model) { return { context: (await contexts().catch(() => ({} as Record<string, number>)))[model], maxOutput: opts.maxTokens ?? 4096 }; },
    /** C-launch: the enclave check alone, at the start (sends no text, costs nothing). Each request checks again. */
    async verify(model) {
      if (!r0.models.verify) return { state: 'unknown', provider: '' };
      try {
        const v: any = await r0.models.verify(model); const bad = (v.checks ?? []).find((c: any) => c.status === 'fail');
        // CODE-proof: every check with its values, the time, and the raw evidence (for /proof and /proof save)
        const full: FullCheck = { state: v.state, provider: v.provider ?? '', model: v.model ?? model, verifiedAt: v.verifiedAt ?? new Date().toISOString(), measurement: v.identity?.measurement, teeType: v.identity?.teeType,
          checks: (v.checks ?? []).map((c: any) => ({ id: String(c.id ?? ''), status: String(c.status ?? ''), ...(c.label ? { label: String(c.label) } : {}), ...(c.detail ? { detail: String(c.detail) } : {}), ...(c.by ? { by: String(c.by) } : {}) })), raw: v };
        return { state: v.state, provider: v.provider ?? '', verifiedAt: full.verifiedAt, full, ...(bad ? { reason: String(bad.label ?? bad.id) } : {}) };
      }
      // NIGHT-3: r0 not reachable (no network) is not a failed check: said as 'not checked'
      catch (e) { const m = (e as Error).message; return { state: /could not be reached|sent nothing for|fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|network/i.test(m) ? 'unreachable' : 'failed', provider: '', reason: m }; }
    },
    /** NIGHT-4ah: the Verified model ids r0 lists now; undefined when r0 cannot be asked (then nothing is hidden) */
    async listed() { try { return (await r0.models.list()).data.map((m) => m.id); } catch { return undefined; } },
    /** S1-dev: Shielded models that take tools (r0 code needs them), when an invite is set */
    async shielded(): Promise<string[]> { try { return (await r0.models.list({ shielded: true })).data.filter((m) => m.r0.tools).map((m) => m.id); } catch { return []; } },
    async complete(p, signal): Promise<Reply> {
      const c = await r0.chat.completions.create({ model: p.model, messages: p.messages, tools: p.tools, tool_choice: 'auto', max_tokens: opts.maxTokens ?? 4096 }, { signal });
      const m = c?.choices?.[0]?.message ?? {};
      return { content: m.content ?? null, tool_calls: m.tool_calls, ...(c?.choices?.[0]?.finish_reason === 'length' ? { cut: true } : {}), verification: c?.r0?.verification && { state: c.r0.verification.state, provider: c.r0.verification.provider }, ...(isShielded(p.model) ? {} : { proof: requestCheck(c?.r0) }), credits: isShielded(p.model) ? 0 : (await price())[p.model] };
    },
  };
}
