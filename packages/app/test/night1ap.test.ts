// NIGHT-1ap: the "too long for this model" note counted four characters a token. A paste of Chinese, Japanese or
// Korean text (about a token a character) looked four times shorter, so the note never came and the model refused.
import { describe, it, expect } from 'vitest';
import { roughTokens, weigh } from '../src/lib/limits.ts';

const chat = (content: string) => ({ messages: [{ id: '1', role: 'user', content, at: 0 }] as any, persona: undefined });
describe('NIGHT-1ap: rough tokens of text that is not English', () => {
  it('Chinese counts about a token a character, Cyrillic about half, English a quarter', () => {
    expect(roughTokens(chat('这'.repeat(20_000)))).toBe(20_000);
    expect(roughTokens(chat('Привет'.repeat(2_000)))).toBe(6_000);
    expect(roughTokens(chat('x'.repeat(4_000)))).toBe(1_000);
  });
  it('20,000 Chinese characters are over a 16k model', () => {
    expect(roughTokens(chat(''), weigh('这'.repeat(20_000)))).toBeGreaterThan(16_384 - 4096);
  });
});
