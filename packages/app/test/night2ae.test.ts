// NIGHT-2ae: a wallet that signs a payment with another account (switched on the wallet's own screen) is stopped on
// the device with a plain sentence; contract accounts and unusual signatures go through as before; the payment
// service's signature code words become one sentence.
import { describe, expect, it } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import { otherSigner } from '../src/lib/wallet.ts';
import { plainBuyError } from '../src/lib/buyError.ts';

const me = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const other = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');
const m = {
  domain: { name: 'USDC', version: '2', chainId: 84532, verifyingContract: '0x036CbD53842c5426634e7929541eC2318f3dCF7e' as const },
  types: { TransferWithAuthorization: [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }] },
  primaryType: 'TransferWithAuthorization' as const,
  message: { from: me.address, to: '0x' + '1'.repeat(40), value: 1000000n, validAfter: 0n, validBefore: 9999999999n, nonce: ('0x' + '2'.repeat(64)) as `0x${string}` },
};
const noCode = async () => false;

describe('NIGHT-2ae payment signed by another account', () => {
  it('the right account passes', async () => {
    expect(await otherSigner(m, await me.signTypedData(m as any), me.address, noCode)).toBeUndefined();
    expect(await otherSigner(m, await me.signTypedData(m as any), me.address.toLowerCase(), noCode)).toBeUndefined();
  });
  it('another account is stopped, both addresses named, nothing paid', async () => {
    const said = await otherSigner(m, await other.signTypedData(m as any), me.address, noCode);
    expect(said).toBe(`Your wallet signed with another account (${other.address}), not ${me.address}. Switch the wallet back to ${me.address}, or tap "Use" for the other account in Account, then buy again. Nothing was paid.`);
  });
  it('contract accounts and signatures that are not plain go through', async () => {
    const sig = await other.signTypedData(m as any);
    expect(await otherSigner(m, sig, me.address, async () => true)).toBeUndefined(); // smart or delegated account
    expect(await otherSigner(m, sig, me.address, async () => { throw new Error('node down'); })).toBeUndefined(); // cannot tell
    expect(await otherSigner(m, sig + '00'.repeat(32), me.address, noCode)).toBeUndefined(); // ERC-1271 / 6492 style
    expect(await otherSigner(m, '0x' + 'ff'.repeat(65), me.address, noCode)).toBeUndefined(); // does not recover
  });
  it('the service\'s signature refusals in one sentence', () => {
    for (const w of ['invalid_exact_evm_signature', 'invalid_exact_evm_failed_to_verify_signature', 'invalid_exact_evm_non_canonical_signature']) {
      expect(plainBuyError(`payment invalid: ${w}`, 'main')).toBe('The payment service could not match the signature to the paying account. If you switched accounts in the wallet while it asked, switch back to the account shown in Account. Nothing was paid: buy again.');
    }
    expect(plainBuyError('payment invalid: invalid_exact_evm_signature_extra', 'main')).toBe('payment invalid: invalid_exact_evm_signature_extra');
  });
});
