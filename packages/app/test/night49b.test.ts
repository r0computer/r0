import { describe, it, expect } from 'vitest';
import { focusLost } from '../src/lib/focusLost.ts';
import { stepSay } from '../src/lib/stepSay.ts';

describe('NIGHT-49b focus and swap steps for screen readers', () => {
  const body = { isConnected: true } as unknown as HTMLElement;
  it('counts a focused button that was disabled as lost focus', () => {
    expect(focusLost({ activeElement: { isConnected: true, disabled: true }, body } as any)).toBe(true);
    expect(focusLost({ activeElement: { isConnected: true, disabled: false }, body } as any)).toBe(false);
  });
  const A = 'Approve exactly 100 USDC for the Uniswap router', T = 'Swap 100 USDC for at least 0.0398 ETH';
  it('says nothing before Buy', () => {
    expect(stepSay(undefined)).toBe('');
    expect(stepSay([{ what: A, state: 'wait' }, { what: T, state: 'wait' }])).toBe('');
  });
  it('says the step in progress, without repeating its own step note', () => {
    expect(stepSay([{ what: A, state: 'sign', note: 'Step 1 of 2: confirm it in your wallet.' }, { what: T, state: 'wait' }]))
      .toBe(`Step 1 of 2, ${A}: waiting for your wallet.`);
    expect(stepSay([{ what: A, state: 'done' }, { what: T, state: 'mining', note: 'Waiting for the network.' }]))
      .toBe(`Step 2 of 2, ${T}: sent, waiting for the network.`);
    expect(stepSay([{ what: A, state: 'sign', note: 'Still waiting for your wallet.' }])).toBe(`${A}: waiting for your wallet. Still waiting for your wallet.`);
  });
  it('says the last step that ended, and a failure before later steps', () => {
    expect(stepSay([{ what: A, state: 'done' }, { what: T, state: 'wait' }])).toBe(`Step 1 of 2, ${A}: confirmed.`);
    expect(stepSay([{ what: A, state: 'done' }, { what: T, state: 'done' }])).toBe(`Step 2 of 2, ${T}: confirmed.`);
    expect(stepSay([{ what: A, state: 'done', note: 'Confirmed on the network.' }])).toBe(`${A}: confirmed.`);
    expect(stepSay([{ what: A, state: 'done' }, { what: T, state: 'failed', note: 'Not sent.' }])).toBe(`Step 2 of 2, ${T}: failed. Not sent.`);
  });
});
