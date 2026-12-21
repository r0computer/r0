import { describe, it, expect } from 'vitest';
import { reasoningDelta } from '../src/client.ts';

describe('reasoning deltas (item 70)', () => {
  it('reads reasoning or reasoning_content, nothing else', () => {
    expect(reasoningDelta({ choices: [{ delta: { reasoning: 'a' } }] })).toBe('a');
    expect(reasoningDelta({ choices: [{ delta: { reasoning_content: 'b' } }] })).toBe('b');
    expect(reasoningDelta({ choices: [{ delta: { content: 'c' } }] })).toBeUndefined();
    expect(reasoningDelta({ choices: [{ delta: { reasoning: 5 } }] })).toBeUndefined();
    expect(reasoningDelta({ choices: [{ delta: { reasoning: '' } }] })).toBeUndefined();
    expect(reasoningDelta(null)).toBeUndefined();
  });
});
