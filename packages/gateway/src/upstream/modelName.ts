// U-names: one naming rule for every provider. The name comes from the open weights (publisher/repository), so the same
// weights read the same wherever they run and two builds of a model never share a name.

const FIXED: Record<string, string> = { gpt: 'gpt', oss: 'oss', glm: 'GLM', kimi: 'Kimi', qwen: 'Qwen', deepseek: 'DeepSeek', llama: 'Llama', gemma: 'Gemma', vl: 'VL', fp8: 'FP8', pro: 'Pro', flash: 'Flash', mini: 'Mini' };
/** Endings that say how a chat model was packaged, not which model it is. */
const DROP = new Set(['it', 'instruct', 'tee', 'chat', 'hf']);

/** "Qwen/Qwen3-VL-30B-A3B-Instruct" -> "Qwen 3 VL 30B A3B"; undefined when the weights are not named that way. */
export function nameFromWeights(weights: string | undefined): string | undefined {
  const repo = weights && /^[\w.-]+\/([\w.-]{1,80})$/.exec(weights)?.[1];
  if (!repo) return undefined;
  const parts = repo.split(/[-_]+/).filter(Boolean);
  while (parts.length > 1 && DROP.has(parts[parts.length - 1].toLowerCase())) parts.pop();
  const words = parts.flatMap((p) => {
    const m = /^(qwen|llama|gemma|glm|kimi|deepseek)(\d[\d.]*)$/i.exec(p); // "Qwen3.6" -> "Qwen", "3.6"
    return m ? [m[1], m[2]] : [p];
  }).map((w) => FIXED[w.toLowerCase()] ?? (/^\d+(\.\d+)?b$|^a\d+b$|^[kv]\d[\d.]*$/i.test(w) ? w.toUpperCase() : w));
  return words.join(' ').replace(/^gpt oss\b/, 'gpt-oss') || undefined;
}
