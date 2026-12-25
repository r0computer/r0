// NIGHT-1j: a provider that refuses messages as overloaded, in plain words; busy copies of a model rank after answering ones.
import { describe, it, expect } from 'vitest';
import { plainLimitError, busyText } from '../src/lib/limits.ts';
import { bestOf } from '../src/lib/sameModel.ts';
import { busyWhy } from '../src/ui/ModelPicker.tsx';
import { busyText as gatewayText } from '../../gateway/src/providerBusy.ts';

const glm = { id: 'z-ai/glm-5.3-flash', name: 'GLM 5.3 Flash' };
describe('provider busy', () => {
  it("the provider's own words become a plain sentence; r0's own limit and other errors stay", () => {
    const raw = 'The service is temporarily overloaded. Please retry with exponential backoff.';
    expect(plainLimitError(raw, 429, glm)).toBe(busyText('GLM 5.3 Flash'));
    expect(plainLimitError(raw, 503, glm)).toBe(busyText('GLM 5.3 Flash'));
    expect(plainLimitError('Rate limit reached for requests', 429, glm)).toMatch(/^GLM 5\.3 Flash is busy at its provider right now/);
    expect(plainLimitError('slow down', 429, glm)).toBe('slow down');
    expect(plainLimitError('provider unavailable, your credits were not used', 502, glm)).toBe('provider unavailable, your credits were not used');
    expect(busyText('GLM 5.3 Flash')).toBe(gatewayText('GLM 5.3 Flash')); // one sentence for both sides
    expect(busyText('X')).not.toMatch(/backoff|retry/i);
  });
  it('a busy copy of a model is used after an equally checked one that answers, never before a better checked one', () => {
    const near = { id: 'a/m', weights: 'm', busy: { since: '2026-12-25T10:00:00.000Z', fails: 3 } }, other = { id: 'b/m', weights: 'm' };
    const v = (state: string) => ({ state, checks: [] }) as any;
    expect(bestOf([near, other], { [near.id]: v('verified'), [other.id]: v('verified') }).id).toBe('b/m');
    expect(bestOf([near, other], { [near.id]: v('verified'), [other.id]: v('failed') }).id).toBe('a/m');
  });
  it('the tag says why, in UTC, and that credits came back', () => {
    expect(busyWhy({ busy: { since: '2026-12-25T10:00:00.000Z', fails: 3 } })).toBe('The last 3 messages to this model failed at its provider (since 10:00 UTC on 2026-12-25). Credits came back each time. Its hardware check is not affected; try again later or pick another model.');
    expect(busyWhy({})).toBe('');
  });
});
