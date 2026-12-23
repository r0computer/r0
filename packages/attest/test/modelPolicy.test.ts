import { describe, it, expect } from 'vitest';
import { isClosedModel, openModelsOnly } from '../src/modelPolicy.ts';
import { NEAR_CANDIDATES } from '../../gateway/src/upstream/near.ts';

describe('model policy', () => {
  it('refuses proxied closed models', () => {
    for (const id of ['anthropic/claude-sonnet-5', 'openai/gpt-6', 'OpenAI/gpt-5-mini', 'google/gemini-3-pro', 'gemini-3-flash', 'x-ai/grok-5',
      'openai/gpt-oss-120b', 'gpt-4o', 'o3', 'o4-mini', 'claude-opus-5', 'some-proxy/claude-3', 'cohere/command-r-plus', 'google/gemma-gemini-x', 'google/gemma 4', 'google/gemma-', '', '  ']) expect(isClosedModel(id), id).toBe(true);
  });
  it('allows open-weight models', () => {
    for (const id of ['Qwen/Qwen3.8-27B', 'z-ai/glm-5.3-flash', 'deepseek-ai/DeepSeek-V4.1-Flash-1214', 'Qwen/Qwen3.6-35B-A3B-FP8',
      'meta-llama/Llama-4-Scout', 'some-host/gpt-oss-120b', 'mistralai/Mistral-Small-3.2', 'google-research/flan', 'google/gemma-4-26B-A4B-it-TEE', 'google/gemma-4-31b-it']) expect(isClosedModel(id), id).toBe(false);
  });
  it('no gateway candidate is a closed model', () => {
    expect(openModelsOnly(NEAR_CANDIDATES)).toEqual(NEAR_CANDIDATES);
  });
});
