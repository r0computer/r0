import { describe, it, expect } from 'vitest';
import { withIdentity } from '../src/client.ts';

describe('SDK identityHint (U-identity-c)', () => {
  const L = 'Your model name is m, an open model on a remote server inside a hardware enclave, used through r0. You are not ChatGPT, and you cannot check your own hardware. If asked which model you are, say m and do not guess another name.';
  it('adds a leading system message, or goes first in the existing one', () => {
    expect(withIdentity([{ role: 'user', content: 'q' }], L)).toEqual([{ role: 'system', content: L }, { role: 'user', content: 'q' }]);
    expect(withIdentity([{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'q' }], L)[0]).toEqual({ role: 'system', content: `${L}\n\nBe brief.` });
  });
});
