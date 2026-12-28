// REVIEW-A: one place for the sentences that say how credits are paid, so the credits sheet, Account and the docs
// cannot contradict the live config again (an outside reviewer found "Test network only ... Mainnet is switched off"
// right above "Buy with real USDC on Base"). tests/payWords.test.ts reads these and the docs against both states.

/** The day real USDC sales on Base opened (MAIN2 GO). */
export const REAL_SINCE = '26 December 2026';

/** The one sentence about payments, used while real sales are open (config carries main2). */
export const PAY_TRUTH = `Real USDC on Base since ${REAL_SINCE}. Test USDC on Base Sepolia also works, for trying.`;

/** Words for the test-USDC purchase in the credits sheet. With main2 on it sits under the real purchase. */
export function testBuyWords(main2On: boolean): { title: string; note: string } {
  return main2On
    ? { title: 'Test: buy with test USDC (Base Sepolia)', note: 'For trying: test USDC on Base Sepolia, a test network, has no value. Credits bought here work the same.' }
    : { title: 'Buy with USDC (Base Sepolia testnet)', note: 'Test network only: payments use test USDC, no real money.' };
}

/** Account's wallet line. Real USDC is paid only from a wallet app (wallet.ts mainnetPayRefusal); a wallet kept on
 *  this device or a passkey account pays with test USDC. Trades stay on Base Sepolia (TRADE GO not given). */
export function walletWords(main2On: boolean): string {
  return main2On
    ? `Optional: chat never needs it. A wallet app you connect (MetaMask, Rabby, Coinbase Wallet) can pay for credits with real USDC on Base (since ${REAL_SINCE}) or test USDC on Base Sepolia; a wallet kept on this device or a passkey account pays with test USDC only. Trades run on Base Sepolia, the test network.`
    : 'Optional: chat never needs it. It pays for credits with test USDC and signs trades, on Base Sepolia (test network only, no real money).';
}

/** Sentences that would deny real sales; any of them in an app string or doc is wrong while main2 is on. */
export const DENIALS: RegExp[] = [
  /mainnet (purchase path )?is (built and )?switched off/i,
  /payments? (and credits )?(stay|are still|remain)s? on Base Sepolia/i,
  /credits? (are|is) (still )?(only )?(bought|paid|sold) (only )?(with|in|on) (test USDC|Base Sepolia)/i,
  /currently on the Base Sepolia \*{0,2}testnet/i,
  /so no real money is involved/i,
  /credit purchases run on Base Sepolia/i,
  /payments use test USDC, no real money/i,
  /\bpaid with x402 test USDC\b/i,
];
