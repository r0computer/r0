// NIGHT-41e: a failed relay read says what happened in a plain sentence, not the gateway's short lower-case code.
import { describe, it, expect } from 'vitest';
import { relayReadError } from '../src/lib/chainRelay.ts';

describe('relayReadError', () => {
  it('busy and a silent node become plain sentences that say what to do', () => {
    expect(relayReadError(503, 'busy, try again in a minute').message).toBe("Too many lookups are going through r0's relay right now. Try again in a minute.");
    expect(relayReadError(502, 'the chain provider did not answer').message).toBe("The public node did not answer through r0's relay. Try again in a minute.");
  });
  it('other gateway texts keep their words, start with a capital and end with a full stop', () => {
    expect(relayReadError(400, 'call 0: method not allowed').message).toBe('Call 0: method not allowed.');
    expect(relayReadError(403, 'chain reads only through the relay.').message).toBe('Chain reads only through the relay.');
    expect(relayReadError(500).message).toBe("r0's relay answered 500.");
  });
});
