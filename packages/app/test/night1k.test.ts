import { describe, it, expect, afterEach } from 'vitest';
import { plainLimitError, CUT_OFF_TEXT } from '../src/lib/limits.ts';
import { IN_BACKGROUND_TEXT, NO_CONNECTION_TEXT, wasInBackground, _setBackgroundForTest } from '../src/lib/netError.ts';

const m = { id: 'qwen', name: 'Qwen' };
describe('NIGHT-1k: a connection lost mid-answer or while the app was in the background', () => {
  afterEach(() => _setBackgroundForTest({}));
  it('says the connection ended mid-answer, not "could not be reached", once text arrived', () => {
    for (const x of ['Load failed', 'Failed to fetch', 'network error', 'ohttp: truncated chunked response'])
      expect(plainLimitError(x, undefined, m, { started: true })).toBe(CUT_OFF_TEXT);
  });
  it('names the background, not the connection, when the page was hidden', () => {
    expect(plainLimitError('Load failed', undefined, m, { started: true, background: true })).toBe(IN_BACKGROUND_TEXT);
    expect(plainLimitError('Load failed', undefined, m, { background: true })).toBe(`${IN_BACKGROUND_TEXT} Try again.`);
    expect(IN_BACKGROUND_TEXT).not.toMatch(/check your connection/i);
  });
  it('keeps every other answer as before', () => {
    expect(plainLimitError('Load failed', undefined, m)).toBe(NO_CONNECTION_TEXT);
    expect(plainLimitError('upstream said no', undefined, m, { started: true, background: true })).toBe('upstream said no');
    expect(plainLimitError('provider unavailable', 502, m, { background: true })).toBe('provider unavailable');
    expect(plainLimitError('message too large', 413, m, { background: true })).toMatch(/too large/);
  });
  it('remembers a hidden period after the request started, and only then', () => {
    _setBackgroundForTest({ lastHiddenEnd: 100 });
    expect(wasInBackground(50)).toBe(true);
    expect(wasInBackground(150)).toBe(false);
    _setBackgroundForTest({ hiddenSince: 10 });
    expect(wasInBackground(500)).toBe(true); // still hidden now
  });
});
