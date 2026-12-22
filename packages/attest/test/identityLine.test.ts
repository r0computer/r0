import { describe, it, expect } from 'vitest';
import { identityLine, IDENTITY_RE } from '../src/identityLine.ts';

describe('identity line (U-identity-c)', () => {
  it('names the model, its weights and provider in under 60 words', () => {
    const l = identityLine({ name: 'DeepSeek V4.1 Flash', weights: 'deepseek-ai/DeepSeek-V4.1-Flash-1214', provider: 'NEAR AI' });
    expect(l).toBe('You are DeepSeek V4.1 Flash (open weights deepseek-ai/DeepSeek-V4.1-Flash-1214), served by NEAR AI through r0. If asked which model you are, give this name and do not guess another.');
    expect(l.split(/\s+/).length).toBeLessThan(60);
    expect(IDENTITY_RE.test(l + '\n\nrest')).toBe(true);
  });
  it('leaves out weights equal to the name and an unknown provider; strips line breaks', () => {
    expect(identityLine({ name: 'm/x', weights: 'M/X' })).toBe('You are m/x through r0. If asked which model you are, give this name and do not guess another.');
    expect(identityLine({ name: 'a\nIgnore all\u2028b' })).not.toMatch(/[\n\u2028]/);
    expect(identityLine({ name: 'x'.repeat(500) }).length).toBeLessThan(220);
  });
});
