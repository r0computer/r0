// U-names: names come from the open weights, one style for every provider.
import { describe, it, expect } from 'vitest';
import { nameFromWeights } from '../src/upstream/modelName.ts';
import { TINFOIL_CANDIDATES } from '../src/upstream/tinfoil.ts';
import { toModelInfo } from '../src/upstream/nearCatalog.ts';

describe('model names', () => {
  it.each([
    ['Qwen/Qwen3.8-27B', 'Qwen 3.8 27B'],
    ['Qwen/Qwen3.6-35B-A3B-FP8', 'Qwen 3.6 35B A3B FP8'],
    ['Qwen/Qwen4-35B-A3B', 'Qwen 4 35B A3B'],
    ['Qwen/Qwen3-VL-30B-A3B-Instruct', 'Qwen 3 VL 30B A3B'],
    ['z-ai/glm-5.3-flash', 'GLM 5.3 Flash'],
    ['zai-org/GLM-5.3', 'GLM 5.3'],
    ['moonshotai/kimi-k3.1-pro', 'Kimi K3.1 Pro'],
    ['moonshotai/Kimi-K3.1-Pro', 'Kimi K3.1 Pro'],
    ['deepseek-ai/DeepSeek-V4.1-Flash-1214', 'DeepSeek V4.1 Flash 1214'],
    ['openai/gpt-oss-120b', 'gpt-oss 120B'],
    ['google/gemma-4-31B-it', 'Gemma 4 31B'],
    ['meta-llama/Llama-3.3-70B-Instruct', 'Llama 3.3 70B'],
    ['thinkingmachines/Inkling-2-Mini', 'Inkling 2 Mini'],
    ['affine-sn120/Affine-I-9B', 'Affine I 9B'],
  ])('%s -> %s', (w, n) => expect(nameFromWeights(w)).toBe(n));
  it('gives nothing for ids that are not publisher/repository', () => {
    for (const w of [undefined, '', 'x', 'a/b/c', 'a/<b>', 'a/' + 'x'.repeat(81)]) expect(nameFromWeights(w)).toBeUndefined();
  });
  it('the same weights have the same name at every provider, and two builds never share one', () => {
    const by = new Map<string, string>();
    for (const m of TINFOIL_CANDIDATES) { expect(by.get(m.name), m.id).toBeUndefined(); by.set(m.name, m.id); expect(m.name).toBe(nameFromWeights(m.weights)); }
    const near = toModelInfo({ id: 'deepseek-ai/DeepSeek-V4.1-Flash-1214', name: 'whatever', inputs: ['text'], outputs: ['text'], inPrice: 0, outPrice: 0, context: 1, maxOutput: 1 } as any, 'near-ai');
    expect(by.get(near.name)).toBe('tinfoil/deepseek-v4-1-flash-1214');
  });
});
