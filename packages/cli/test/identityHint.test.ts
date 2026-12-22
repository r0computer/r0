import { describe, it, expect } from 'vitest';
import { withIdentity } from '../src/client.ts';

describe('SDK identityHint (U-identity-c)', () => {
  const L = 'You are m through r0. If asked which model you are, give this name and do not guess another.';
  it('adds a leading system message, or goes first in the existing one', () => {
    expect(withIdentity([{ role: 'user', content: 'q' }], L)).toEqual([{ role: 'system', content: L }, { role: 'user', content: 'q' }]);
    expect(withIdentity([{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'q' }], L)[0]).toEqual({ role: 'system', content: `${L}\n\nBe brief.` });
  });
});
