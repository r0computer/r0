import { describe, it, expect } from 'vitest';
import { identityLine, IDENTITY_RE } from '../src/identityLine.ts';

describe('identity line (U-identity-c)', () => {
  it('names the model, its weights and provider in under 60 words', () => {
    const l = identityLine({ name: 'DeepSeek V4.1 Flash', weights: 'deepseek-ai/DeepSeek-V4.1-Flash-1214', provider: 'NEAR AI' });
    expect(l).toBe('Your model name is DeepSeek V4.1 Flash (open weights deepseek-ai/DeepSeek-V4.1-Flash-1214), an open model served by NEAR AI on a remote server inside a hardware enclave, used through r0. You are not ChatGPT, and you cannot check your own hardware. If asked which model you are, say DeepSeek V4.1 Flash and do not guess another name.');
    expect(l.split(/\s+/).length).toBeLessThan(60);
    expect(IDENTITY_RE.test(l + '\n\nrest')).toBe(true);
  });
  it('leaves out weights equal to the name and an unknown provider; strips line breaks', () => {
    expect(identityLine({ name: 'm/x', weights: 'M/X' })).toBe('Your model name is m/x, an open model on a remote server inside a hardware enclave, used through r0. You are not ChatGPT, and you cannot check your own hardware. If asked which model you are, say m/x and do not guess another name.');
    expect(identityLine({ name: 'a\nIgnore all\u2028b' })).not.toMatch(/[\n\u2028]/);
    expect(identityLine({ name: 'x'.repeat(500) }).length).toBeLessThan(480);
    expect(IDENTITY_RE.test(identityLine({ name: 'x'.repeat(500), weights: 'y'.repeat(500), provider: 'z'.repeat(500) }))).toBe(true);
  });
});
