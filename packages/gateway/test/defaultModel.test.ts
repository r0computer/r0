import { describe, it, expect } from 'vitest';
import { pickDefault, DEFAULT_PREFERENCE } from '../src/defaultModel.ts';

describe('U-speed: the model a new chat starts with', () => {
  const ms = (...ids: string[]) => ids.map((id) => ({ id }));
  it('the first preferred model that is listed now; none listed: nothing (the app takes the first model)', () => {
    expect(pickDefault(ms('deepseek-ai/DeepSeek-V4.1-Flash-1017', 'Qwen/Qwen3.6-35B-A3B-FP8'), DEFAULT_PREFERENCE, undefined)).toBe('Qwen/Qwen3.6-35B-A3B-FP8');
    expect(pickDefault(ms('deepseek-ai/DeepSeek-V4.1-Flash-1017', 'x/y'), DEFAULT_PREFERENCE, undefined)).toBe('deepseek-ai/DeepSeek-V4.1-Flash-1017');
    expect(pickDefault(ms('demo/a'), DEFAULT_PREFERENCE, undefined)).toBeUndefined();
  });
  it('R0_DEFAULT_MODEL goes first, only when listed', () => {
    expect(pickDefault(ms('a/b', 'Qwen/Qwen3.6-35B-A3B-FP8'), DEFAULT_PREFERENCE, 'a/b')).toBe('a/b');
    expect(pickDefault(ms('Qwen/Qwen3.6-35B-A3B-FP8'), DEFAULT_PREFERENCE, 'gone/model')).toBe('Qwen/Qwen3.6-35B-A3B-FP8');
  });
});
