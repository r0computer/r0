import { describe, it, expect } from 'vitest';
import { demoAnswer } from '../src/upstream/mock.ts';
import { saltLine } from '../../attest/src/cacheTag.ts';

describe('demo model and the prompt-cache tag (items 147, 149)', () => {
  const t = 'c'.repeat(24);
  it('does not count the tag as persona text, and still sees a persona after it', () => {
    expect(demoAnswer({ messages: [{ role: 'system', content: saltLine(t) }, { role: 'user', content: 'hi' }] })).not.toMatch(/persona instructions/);
    expect(demoAnswer({ messages: [{ role: 'system', content: `${saltLine(t)}\n\nBe brief.` }, { role: 'user', content: 'hi' }] })).toMatch(/persona instructions \(9 characters\)/);
  });
  it('reports the tag on "cache test"', () => {
    expect(demoAnswer({ messages: [{ role: 'system', content: saltLine(t) }, { role: 'user', content: 'cache test' }] })).toContain(`cache tag ${t}.`);
    expect(demoAnswer({ messages: [{ role: 'user', content: 'cache test' }] })).toContain('did not start with a cache tag');
  });
});
