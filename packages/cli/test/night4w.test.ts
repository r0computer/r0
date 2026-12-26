// NIGHT-4w: a model id r0 does not list is answered with the closest listed ids.
import { describe, it, expect } from 'vitest';
import { nearModels } from '../src/sdk.ts';

const IDS = ['zai-org/GLM-5', 'deepseek-ai/DeepSeek-V3.2', 'openai/gpt-oss-120b', 'qwen/qwen3-coder-480b', 'google/gemma-4-31b'];
describe('NIGHT-4w: closest models', () => {
  it('finds case, prefix, version and typo mistakes', () => {
    expect(nearModels('glm-5', IDS)).toEqual(['zai-org/GLM-5']);
    expect(nearModels('deepseek-v3', IDS)[0]).toBe('deepseek-ai/DeepSeek-V3.2');
    expect(nearModels('gpt-oss-12b', IDS)[0]).toBe('openai/gpt-oss-120b');
    expect(nearModels('qwen3-codr-480b', IDS)).toEqual(['qwen/qwen3-coder-480b']);
    expect(nearModels('GOOGLE/GEMMA-4-31B', IDS)).toEqual(['google/gemma-4-31b']);
  });
  it('names nothing for an unrelated id, and at most three', () => {
    expect(nearModels('claude-opus', IDS)).toEqual([]);
    expect(nearModels('a', ['a1', 'a2', 'a3', 'a4']).length).toBe(3);
  });
});
