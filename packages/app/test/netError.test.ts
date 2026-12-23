import { describe, it, expect } from 'vitest';
import { plainNetError, NO_CONNECTION_TEXT } from '../src/lib/netError.ts';

describe('plainNetError (self-audit 2026-12-23)', () => {
  it("turns each browser's lost-connection words into one plain sentence", () => {
    for (const m of ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.', 'network error'])
      expect(plainNetError(new TypeError(m))).toBe(NO_CONNECTION_TEXT);
  });
  it('leaves other errors as they are', () => {
    const busy = 'Too many requests from this connection right now. Wait a minute, then try again.';
    expect(plainNetError(new Error(busy))).toBe(busy);
    expect(plainNetError('the model fetch failed its check')).toBe('the model fetch failed its check');
    expect(plainNetError(undefined)).toBe('failed');
  });
});
