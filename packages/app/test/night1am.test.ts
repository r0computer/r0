// NIGHT-1am: a screen reader user hears the answer's verdict when it ends, and each message has a heading to jump to.
import { describe, it, expect } from 'vitest';
import { endedText, msgHeading } from '../src/lib/answerAnnounce.ts';

describe('NIGHT-1am: verdict and message headings for screen readers', () => {
  it('the end of an answer says its verdict', () => {
    expect(endedText({ role: 'assistant', model: 'm1', content: 'two words' }, () => 'Model One', 'Verified: hardware enclave'))
      .toBe('Answer ready from Model One, 2 words. Verified: hardware enclave.');
    expect(endedText({ role: 'assistant', content: 'x' }, undefined, 'Shielded: the provider reads the text.')).toBe('Answer ready, 1 word. Shielded: the provider reads the text.');
    expect(endedText({ role: 'assistant', content: 'x' }, undefined, '  ')).toBe('Answer ready, 1 word.');
    expect(endedText({ role: 'assistant', error: 'e', content: 'x' }, undefined, 'Verified: hardware enclave')).toBe('The answer stopped. The reason is shown below the message.');
  });
  it('each message gets a heading naming who wrote it', () => {
    const name = (id?: string) => (id === 'q' ? 'Qwen 3.6' : id ?? '');
    expect(msgHeading({ role: 'user' }, name)).toBe('Your message');
    expect(msgHeading({ role: 'assistant', model: 'q' }, name)).toBe('Answer from Qwen 3.6');
    expect(msgHeading({ role: 'assistant', model: 'q', alt: {} }, name)).toBe('Two answers');
    expect(msgHeading({ role: 'assistant' }, name)).toBe('Answer');
  });
});
