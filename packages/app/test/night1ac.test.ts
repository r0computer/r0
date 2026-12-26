// NIGHT-1ac: the end of an answer is said to screen readers, without its text.
import { describe, it, expect } from 'vitest';
import { endedText } from '../src/lib/answerAnnounce.ts';

describe('NIGHT-1ac: answer end for screen readers', () => {
  it('names the model and the length, never the text', () => {
    const t = endedText({ role: 'assistant', model: 'm1', content: 'The secret plan is ready now' }, () => 'Model One');
    expect(t).toBe('Answer ready from Model One, 6 words.');
    expect(t).not.toMatch(/secret/);
    expect(endedText({ role: 'assistant', content: 'one' })).toBe('Answer ready, 1 word.');
  });
  it('a stopped answer points to the reason', () => {
    expect(endedText({ role: 'assistant', error: 'x', content: 'part' })).toBe('The answer stopped. The reason is shown below the message.');
    expect(endedText({ role: 'user', content: 'q' })).toBe('The answer stopped before it began.');
    expect(endedText(undefined)).toBe('The answer stopped before it began.');
  });
});
