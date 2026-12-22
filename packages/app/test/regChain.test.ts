// U-regchain: since MAIN1 the enclave records are on Base mainnet. The "Recorded onchain" check must count records on the
// chain r0 records on now (it counted Base Sepolia records only, so every mainnet record showed "not recorded yet").
import { describe, it, expect } from 'vitest';
import { knownOn } from '../src/lib/verify.ts';

const rows = [
  { model: 'm', measurement: 'aa', network: 'base' },
  { model: 'm', measurement: 'bb', network: 'base-sepolia' },
  { model: 'm', measurement: 'cc', network: 'anvil-fork' },
  { model: 'other', measurement: 'dd', network: 'base' },
];

describe('knownOn', () => {
  it('counts records on Base when r0 records on Base', () => expect([...knownOn(rows, 'm', 'base')]).toEqual(['aa']));
  it('counts records on Base Sepolia when r0 records there', () => expect([...knownOn(rows, 'm', 'base-sepolia')]).toEqual(['bb']));
  it('never counts a local fork', () => {
    expect(knownOn(rows, 'm', 'anvil-fork').size).toBe(0);
    expect(knownOn(rows, 'm', 'none').size).toBe(0);
  });
});
