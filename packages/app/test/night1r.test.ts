// NIGHT-1r: microphone errors say what happened and what to do (a phone in a call is not "no microphone").
import { describe, expect, it } from 'vitest';
import { micError, NO_RECORDING } from '../src/lib/voice/record.ts';

const err = (name: string) => Object.assign(new Error('x'), { name });
describe('NIGHT-1r microphone errors', () => {
  it('names each case', () => {
    expect(micError(err('NotAllowedError'))).toMatch(/^Microphone access is blocked for this site\. Allow the microphone in the browser's site settings/);
    expect(micError(err('SecurityError'))).toMatch(/blocked for this site/);
    expect(micError(err('NotReadableError'))).toBe('The microphone is in use by another app (a call or a recording). End that, then tap the microphone again.');
    expect(micError(err('AbortError'))).toMatch(/in use by another app/);
    expect(micError(err('NotFoundError'))).toBe('No microphone found.');
    expect(micError(err('OverconstrainedError'))).toBe('No microphone found.');
    expect(micError(err('TypeError'))).toBe('The microphone could not be opened (TypeError). Try again.');
    expect(micError(undefined)).toBe('The microphone could not be opened. Try again.');
  });
  it('a browser that cannot record says how to get one that can', () => {
    expect(NO_RECORDING).toMatch(/^This browser cannot record audio\. If r0 opened inside another app, open it in your phone's own browser/);
  });
});
