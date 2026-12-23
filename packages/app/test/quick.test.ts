import { describe, it, expect } from 'vitest';
import { effortFor } from '../src/lib/quick.ts';

describe('U-effort: what Quick sends', () => {
  it('sends the listed level only when it is on, only in encrypted bodies', () => {
    expect(effortFor({ quick: 'low', e2ee: 'ehbp' }, true)).toBe('low');
    expect(effortFor({ quick: 'none', e2ee: 'ehbp' }, true)).toBe('none');
    expect(effortFor({ quick: 'low', e2ee: 'ehbp' }, false)).toBeUndefined();
    expect(effortFor({ e2ee: 'ehbp' }, true)).toBeUndefined();
    // U-effort3: NEAR models the gateway marks (encrypted body too); never Chutes (a minute slower at low, live)
    expect(effortFor({ quick: 'low', e2ee: 'near-v4' }, true)).toBe('low');
    expect(effortFor({ quick: 'low' }, true)).toBe('low');
    expect(effortFor({ quick: 'low', e2ee: 'chutes-v1' }, true)).toBeUndefined();
  });
  it('passes on no other value from the gateway (it could mark one user)', () => {
    for (const quick of ['high', 'user-1234', '', 'LOW']) expect(effortFor({ quick, e2ee: 'ehbp' }, true)).toBeUndefined();
  });
});

describe('U-speed: Quick for short questions', () => {
  const kimi = { quick: 'low', e2ee: 'near-v4', quickAuto: true };
  it('only short questions without files, only on models marked quickAuto, only when the setting is on', async () => {
    const { effortOf, shortQuestion } = await import('../src/lib/quick.ts');
    expect(shortQuestion('hi')).toBe(true);
    expect(shortQuestion('')).toBe(false);
    expect(shortQuestion('word '.repeat(26))).toBe(false);
    expect(shortQuestion('x'.repeat(241))).toBe(false);
    expect(shortQuestion('fix ```a```')).toBe(false);
    expect(effortOf(kimi, { text: 'Why is the sky blue?', files: 0 }, false, true)).toEqual({ effort: 'low', auto: true });
    expect(effortOf(kimi, { text: 'Why is the sky blue?', files: 1 }, false, true)).toEqual({});
    expect(effortOf(kimi, { text: 'word '.repeat(40), files: 0 }, false, true)).toEqual({});
    expect(effortOf(kimi, { text: 'hi', files: 0 }, false, false)).toEqual({}); // setting off
    expect(effortOf({ quick: 'low', e2ee: 'near-v4' }, { text: 'hi', files: 0 }, false, true)).toEqual({}); // not marked (DeepSeek, Qwen)
    expect(effortOf({ ...kimi, e2ee: 'chutes-v1' }, { text: 'hi', files: 0 }, false, true)).toEqual({}); // never Chutes
    // Quick (always) wins and is not "automatic"
    expect(effortOf(kimi, { text: 'word '.repeat(40), files: 2 }, true, false)).toEqual({ effort: 'low' });
  });
});

describe('U-speed: start model', () => {
  it("the gateway's default when listed, else the first model", async () => {
    const { startModel } = await import('../src/lib/api.ts');
    const ms = [{ id: 'a' }, { id: 'b' }];
    expect(startModel({ defaultModel: 'b' }, ms)?.id).toBe('b');
    expect(startModel({ defaultModel: 'gone' }, ms)?.id).toBe('a');
    expect(startModel({}, ms)?.id).toBe('a');
    expect(startModel({}, [])).toBeUndefined();
  });
});
