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
