import { describe, it, expect } from 'vitest';
import { freshness, CHECK_MAX_AGE_MS } from '../src/lib/freshness.ts';

const at = Date.parse('2026-12-19T12:00:00Z');
const v = (state = 'verified') => ({ verifiedAt: new Date(at).toISOString(), state });

describe('how fresh the check is', () => {
  it('says when the check was made and until when messages use it', () => {
    expect(CHECK_MAX_AGE_MS).toBe(600_000);
    expect(freshness(v(), false, at + 20_000)).toMatch(/^This device checked the enclave just now\. Messages sent until .+ use this check; after that the next message checks again first\.$/);
    expect(freshness(v('degraded'), false, at + 3 * 60_000)).toMatch(/^This device checked the enclave 3 minutes ago\. Messages sent until/);
    expect(freshness(v(), false, at + 60_000)).toMatch(/1 minute ago\./);
  });
  it('after 10 minutes, in strict mode and after a failure it says the next message checks again', () => {
    expect(freshness(v(), false, at + 11 * 60_000)).toBe('This device checked the enclave 11 minutes ago. That is more than 10 minutes ago, so the next message checks again first.');
    expect(freshness(v(), true, at + 60_000)).toBe('This device checked the enclave 1 minute ago. Strict mode is on: every message is checked again first, with a new random number.');
    expect(freshness(v('failed'), false, at + 2 * 3600_000)).toBe('This device checked the enclave 2 hours ago. Nothing is sent after a failed check; the next message checks again first.');
    expect(freshness({ verifiedAt: 'bad', state: 'verified' }, false, at)).toBe('');
  });
});
