import { describe, it, expect } from 'vitest';
import { quickMarks } from '../src/upstream/tinfoil.ts';
import { withQuick } from '../src/upstream/near.ts';

describe('U-speed2: thinking marks', () => {
  it('Tinfoil: short thinking by default only where it measured faster; the listed level only if known', () => {
    expect(quickMarks('tinfoil/glm-5-3', 'low')).toEqual({ quick: 'low', quickAuto: true });
    expect(quickMarks('tinfoil/deepseek-v4-1-flash', 'none')).toEqual({ quick: 'none', quickAuto: true });
    expect(quickMarks('tinfoil/gpt-oss-120b', 'low')).toEqual({ quick: 'low' }); // no measured gain
    expect(quickMarks('tinfoil/glm-5-3', 'high')).toEqual({});
    expect(quickMarks('tinfoil/glm-5-3', undefined)).toEqual({});
    expect(quickMarks('glm-5-3', 'low')).toEqual({ quick: 'low' }); // the prefix is part of the id
  });
  it('NEAR: a saved list gets the marks of the current code, never its own', () => {
    expect(withQuick({ id: 'Qwen/Qwen3.6-35B-A3B-FP8', name: 'q' })).toEqual({ id: 'Qwen/Qwen3.6-35B-A3B-FP8', name: 'q', quick: 'none', quickAuto: true });
    expect(withQuick({ id: 'Qwen/Qwen3-VL-30B-A3B-Instruct', quick: 'user-1234', quickAuto: true })).toEqual({ id: 'Qwen/Qwen3-VL-30B-A3B-Instruct' });
    expect(withQuick({ id: 'z-ai/glm-5.3-flash', quick: 'none' })).toEqual({ id: 'z-ai/glm-5.3-flash', quick: 'low', quickAuto: true });
  });
});
