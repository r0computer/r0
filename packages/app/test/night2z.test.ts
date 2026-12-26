// NIGHT-2z: a second send to the same address within the hour is said on the review card (memory only).
import { describe, it, expect, beforeEach } from 'vitest';
import { rememberSend, sentBefore, forgetSends, RECENT_MS } from '../src/lib/sendFunds.ts';

const A = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC', B = '0x' + '22'.repeat(20), H = '0x' + 'ab'.repeat(32);
beforeEach(forgetSends);

describe('NIGHT-2z: sent before', () => {
  it('names the last send to that address, any letter case, within the hour', () => {
    const t = 1_000_000_000;
    expect(sentBefore(A, t)).toBe('');
    rememberSend({ to: A, asset: 'USDC', amount: 25_000_000n, at: t, hash: H, state: 'done' });
    expect(sentBefore(A.toLowerCase(), t + 3 * 60_000)).toBe(`You already sent 25 USDC to this address 3 minutes ago from this page, and it arrived (transaction ${H.slice(0, 10)}…). Sending now sends again; check your wallet's activity list first.`);
    expect(sentBefore(A, t + 20_000)).toMatch(/a minute ago/);
    expect(sentBefore(B, t + 60_000)).toBe('');
    expect(sentBefore(A, t + RECENT_MS + 1)).toBe('');
  });
  it('says how the earlier one ended', () => {
    const t = 5_000_000;
    rememberSend({ to: A, asset: 'ETH', amount: 10n ** 16n, at: t, hash: H, state: 'unseen' });
    expect(sentBefore(A, t + 60_000)).toMatch(/0\.01 ETH .*not confirmed yet when r0 stopped watching; it may still land/);
    rememberSend({ to: A, asset: 'ETH', amount: 10n ** 16n, at: t + 1, hash: H, state: 'replaced', arrived: false });
    expect(sentBefore(A, t + 60_000)).toMatch(/cancelled in the wallet \(nothing was moved\)/);
    rememberSend({ to: A, asset: 'ETH', amount: 10n ** 16n, at: t + 2, hash: H, state: 'reverted' });
    expect(sentBefore(A, t + 60_000)).toMatch(/failed on Base \(nothing was moved\)/);
  });
});
