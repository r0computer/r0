// NIGHT-2ac: a wallet that refuses a transaction with the node's reason (MetaMask nests it in -32603 data, viem-style
// wallets put it in shortMessage/details, Rabby and Coinbase answer -32000, WalletConnect 5000, some no code at all).
// Before, every coded refusal said "Try again, or close and reopen the wallet" and an uncoded one showed the raw text.
import { describe, it, expect } from 'vitest';
import { txRefusal, WalletError } from '../src/lib/walletAsk.ts';

const err = (code: number | undefined, message: string, extra: object = {}) => Object.assign(new Error(message), code === undefined ? {} : { code }, extra);

describe('txRefusal', () => {
  it('not enough ETH for the fee: names the network, says nothing was sent, no raw text', () => {
    const e = txRefusal(err(-32603, 'Internal JSON-RPC error.', { data: { code: -32000, message: 'insufficient funds for gas * price + value: have 0 want 1' } }), { chainId: 8453 })!;
    expect(e).toBeInstanceOf(WalletError);
    expect(e.message).toBe('This account does not have enough ETH on Base for this and its network fee. Nothing was sent. Add a little ETH to the account on Base, then try again.');
    expect(txRefusal(err(undefined, 'Insufficient funds for gas'), { chainId: 84532 })!.message).toMatch(/on Base Sepolia \(test network\)/);
  });
  it('a revert is not "try again": the same will fail', () => {
    for (const x of [err(-32000, 'execution reverted'), err(-32603, 'x', { data: { originalError: { message: 'gas required exceeds allowance (0)' } } }),
      err(undefined, 'The contract function "swap" reverted.', { shortMessage: 'Execution reverted with reason: STF' }), err(-32603, 'cannot estimate gas; transaction may fail')]) {
      const m = txRefusal(x, { chainId: 8453 })!.message;
      expect(m).toMatch(/would fail on Base, so it was not sent\. Nothing was sent\. The same again will fail too/);
      expect(m).not.toMatch(/STF|allowance \(0\)|reverted\./);
    }
  });
  it('nonce too low / already known: it may have gone through, check activity (no "nothing was sent")', () => {
    for (const t of ['nonce too low', 'already known', 'replacement transaction underpriced', 'Known transaction: 0xabc']) {
      const m = txRefusal(err(-32000, t))!.message;
      expect(m).toMatch(/may have gone through: check the wallet's activity list/);
      expect(m).not.toMatch(/Nothing was sent/);
    }
  });
  it('fee too low, other network, token balance', () => {
    expect(txRefusal(err(-32000, 'max fee per gas less than block base fee: address 0x1, maxFeePerGas: 1 baseFee: 2'), { chainId: 8453 })!.message).toMatch(/^The network fee the wallet set was too low for Base right now\. Nothing was sent\. Try again/);
    expect(txRefusal(err(-32603, 'ChainId mismatch: target chain does not match'), { chainId: 84532 })!.message).toMatch(/Switch the wallet to Base Sepolia/);
    expect(txRefusal(err(-32603, 'execution reverted: ERC20: transfer amount exceeds balance'))!.message).toMatch(/does not hold enough of this token/);
  });
  it('declines without 4001 (WalletConnect 5000, -32603 with "User rejected", no code) count as declines', () => {
    for (const x of [err(5000, 'User rejected.'), err(-32603, 'MetaMask Tx Signature: User denied transaction signature.'), err(undefined, 'Request rejected by user')]) {
      const e = txRefusal(x, { sent: 'Step 2 of 2 and after were not sent; the steps marked done above were.' })!;
      expect(e.message).toBe('You declined in the wallet. Step 2 of 2 and after were not sent; the steps marked done above were.');
      expect(e.code).toBe(4001);
    }
  });
  it('leaves the usual cases to the usual sentences: 4100, a waiting request, disconnected, unknown text, r0\'s own errors', () => {
    expect(txRefusal(err(4100, 'not authorized'))).toBeUndefined();
    expect(txRefusal(err(-32002, 'Request already pending: insufficient funds'))).toBeUndefined();
    expect(txRefusal(err(4900, 'disconnected'))).toBeUndefined();
    expect(txRefusal(err(-32603, 'Internal JSON-RPC error.'))).toBeUndefined();
    expect(txRefusal(new WalletError('The price moved.'))).toBeUndefined();
  });
});
