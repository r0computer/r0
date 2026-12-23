// U-speed: the model a new chat starts with. Measured on 2026-12-23 (research/u-speed.md), 3 to 5 runs per prompt
// through r0: Qwen3.6 35B A3B wrote its first word about 0.35 s after sending and finished a short paragraph in about
// 3.3 s; DeepSeek V4.1 Flash 1017 (the earlier default) took 1.5 to 2.4 s and 6 to 7.8 s. Both pass every hardware
// check; Qwen costs the fewest credits. The first preferred model that is listed now is offered; none: the app takes
// the first listed model, as before. R0_DEFAULT_MODEL (one id) goes first.
export const DEFAULT_PREFERENCE = ['Qwen/Qwen3.6-35B-A3B-FP8', 'deepseek-ai/DeepSeek-V4.1-Flash-1017'];

export function pickDefault(models: { id: string }[], prefer: string[] = DEFAULT_PREFERENCE, env = process.env.R0_DEFAULT_MODEL): string | undefined {
  const ids = new Set(models.map((m) => m.id));
  return [...(env ? [env] : []), ...prefer].find((id) => ids.has(id));
}
