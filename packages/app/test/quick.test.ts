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

describe('U-speed2: short thinking by default', () => {
  const kimi = { quick: 'none', e2ee: 'near-v4', quickAuto: true };
  it('every message to a marked model, unless this one asked to think longer or the setting is off', async () => {
    const { effortOf, shortByDefault } = await import('../src/lib/quick.ts');
    expect(effortOf(kimi, {}, false, true)).toEqual({ effort: 'none', auto: true });
    expect(effortOf(kimi, { longer: true }, false, true)).toEqual({});
    expect(effortOf(kimi, { longer: true }, true, true)).toEqual({}); // Think longer also beats Quick
    expect(effortOf(kimi, {}, false, false)).toEqual({}); // setting off
    expect(effortOf(kimi, {}, true, false)).toEqual({ effort: 'none' }); // setting off, Quick on
    expect(effortOf({ quick: 'low', e2ee: 'ehbp' }, {}, false, true)).toEqual({}); // not marked (gpt-oss)
    expect(effortOf({ quick: 'low', e2ee: 'ehbp' }, {}, true, true)).toEqual({ effort: 'low' }); // Quick there
    expect(effortOf({ ...kimi, e2ee: 'chutes-v1' }, {}, false, true)).toEqual({}); // never Chutes
    expect(effortOf({ quickAuto: true, e2ee: 'near-v4' }, {}, false, true)).toEqual({}); // no level listed
    expect(effortOf({ ...kimi, quick: 'high' }, {}, false, true)).toEqual({}); // only the two known values
    expect(shortByDefault(kimi, true)).toBe(true);
    expect(shortByDefault(kimi, false)).toBe(false);
    expect(shortByDefault(undefined, true)).toBe(false);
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
