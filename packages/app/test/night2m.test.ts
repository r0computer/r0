// NIGHT-2m: a refused purchase says what to do in plain words; unknown reasons stay as the server wrote them.
import { describe, expect, it } from 'vitest';
import { plainBuyError } from '../src/lib/buyError.ts';

describe('NIGHT-2m refused purchases', () => {
  it('too little USDC: plain, with the faucet on the test network only', () => {
    expect(plainBuyError('payment invalid: invalid_exact_evm_insufficient_balance', 'test')).toBe("Your wallet does not hold enough test USDC on Base Sepolia for this pack. Nothing was paid. Free test USDC comes from Circle's faucet (faucet.circle.com, pick Base Sepolia); then buy again.");
    expect(plainBuyError('payment invalid: insufficient_funds', 'main')).toBe('Your wallet does not hold enough USDC on Base for this pack. Nothing was paid. Add USDC on Base to the wallet, then buy again.');
  });
  it('other reasons a user can act on', () => {
    expect(plainBuyError('payment invalid: invalid_exact_evm_nonce_already_used', 'test')).toMatch(/^This payment was already used once\./);
    expect(plainBuyError('payment invalid: invalid_exact_evm_payload_authorization_valid_before', 'test')).toMatch(/already expired: the clock on this device is probably slow/); // NIGHT-2ag wording
    expect(plainBuyError('payment invalid: invalid_exact_evm_network_mismatch', 'main')).toBe('The wallet signed for another network, not Base. Nothing was paid.');
    expect(plainBuyError('payment invalid: invalid_exact_evm_payload_undeployed_smart_wallet', 'test')).toMatch(/not set up on the network yet/);
  });
  it('anything else is left as it was', () => {
    expect(plainBuyError('payment invalid: r0 test: payment captured, not settled', 'test')).toBe('payment invalid: r0 test: payment captured, not settled');
    expect(plainBuyError('no credit pack p9', 'test')).toBe('no credit pack p9');
  });
});
