// SALT-echo: a model that repeats r0's chat tag line at the start of its answer; the line is taken off, nothing else.
import { describe, it, expect } from 'vitest';
import { EchoedTagFilter, withoutEchoedTag, saltLine } from '../src/cacheTag.ts';

const TAG = saltLine('0123456789abcdef01234567');
const stream = (parts: string[]) => { const f = new EchoedTagFilter(); return parts.map((p) => f.push(p)).join('') + f.end(); };

describe('echoed chat tag', () => {
  it('a leading tag line and its blank lines go, also when it arrives in small pieces', () => {
    const ans = `${TAG}\n\nThe capital of France is Paris.`;
    expect(withoutEchoedTag(ans)).toBe('The capital of France is Paris.');
    for (const size of [1, 2, 3, 7, 40]) {
      const parts = ans.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g'))!;
      expect(stream(parts)).toBe('The capital of France is Paris.');
    }
    expect(withoutEchoedTag(`  ${TAG}  Paris.`)).toBe('Paris.');
    expect(withoutEchoedTag(TAG)).toBe('');
  });
  it('anything else is passed on unchanged, held back no longer than needed', () => {
    for (const a of ['[citation needed] yes', '[chat tag is a thing] ok', `${saltLine('XYZ'.repeat(8))} x`, 'Paris.', '', `Paris. ${TAG}`, '[chat tag 0123'])
      expect(stream(a.split(''))).toBe(a);
    const f = new EchoedTagFilter();
    expect(f.push('Hello')).toBe('Hello'); // not the tag: out at once
    expect(f.push(` ${TAG}`)).toBe(` ${TAG}`); // only the start is ever touched
    const g = new EchoedTagFilter();
    expect(g.push('[chat')).toBe(''); // could still be the tag
    expect(g.push(' room]')).toBe('[chat room]');
  });
});
