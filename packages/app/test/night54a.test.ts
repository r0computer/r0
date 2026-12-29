// NIGHT-54a: a sync code read off a phone and typed on a laptop (or the other way round).
import { describe, it, expect } from 'vitest';
import { newSyncCode, parseCode, formatCode } from '../../attest/src/sync.ts';

describe('sync code typed from another screen', () => {
  const c = newSyncCode();
  const body = c.slice(7);
  it('takes the prefix read as the letter o, quotes, other dashes and no dashes', () => {
    for (const t of [`rosync-${body}`, `RO SYNC ${body.replace(/-/g, ' ')}`, `"${c}"`, `\u201c${c}\u201d`, c.replace(/-/g, '\u2013'), body.replace(/-/g, ''), ` ${c.toUpperCase()}\n`])
      expect(formatCode(parseCode(t))).toBe(c);
  });
  it('names a digit that cannot be in a code, where it is and what it probably is', () => {
    const t = c.slice(0, 7 + 5 * 5) + '0' + c.slice(7 + 5 * 5 + 1); // first letter of group 6
    expect(() => parseCode(t)).toThrow('so "0" in group 6 cannot be in it (it is probably the letter o).');
    const one = c.slice(0, 7) + '1' + c.slice(8);
    expect(() => parseCode(one)).toThrow('"1" in group 1 cannot be in it (it is probably the letter l or i)');
    expect(() => parseCode(c.slice(0, 7) + '#' + c.slice(8))).toThrow(/"#" in group 1 cannot be in it\.$/);
  });
  it('says how many letters are missing or too many', () => {
    expect(() => parseCode(c.slice(0, -1))).toThrow(/This one has 51: 1 missing\.$/);
    expect(() => parseCode(c + 'ab')).toThrow(/This one has 54: 2 too many\.$/);
    expect(() => parseCode('')).toThrow(/^That is not a sync code\. It starts with r0sync- and has 52 letters and digits after it\.$/);
  });
});
