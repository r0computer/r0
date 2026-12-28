// NIGHT-2m: a purchase the payment service refused showed its code word: "payment invalid:
// invalid_exact_evm_insufficient_balance". The reasons a user can do something about become a plain sentence; others
// stay as they are. Each sentence says nothing was paid, which is true for every refusal before settlement.
export function plainBuyError(why: string, net: 'test' | 'main'): string {
  const usdc = net === 'test' ? 'test USDC on Base Sepolia' : 'USDC on Base';
  if (/insufficient_(balance|funds)/i.test(why)) return `Your wallet does not hold enough ${usdc} for this pack. Nothing was paid.${net === 'test' ? ' Free test USDC comes from Circle\'s faucet (faucet.circle.com, pick Base Sepolia); then buy again.' : ' Add USDC on Base to the wallet, then buy again.'}`;
  if (/nonce_already_used/i.test(why)) return 'This payment was already used once. Nothing more was paid: buy again for new credits.';
  if (/valid_(before|after)/i.test(why)) return 'The payment arrived outside its time window (is the clock on this device right?). Nothing was paid: buy again.';
  if (/network_mismatch/i.test(why)) return `The wallet signed for another network, not ${net === 'test' ? 'Base Sepolia' : 'Base'}. Nothing was paid.`;
  // NIGHT-2ae: a signature the service could not match to the paying account (most often an account switched in the
  // wallet while it asked); the device check stops the plain case before sending, this covers the rest
  if (/(invalid_exact_evm_(signature|failed_to_verify_signature|failed_to_parse_signature|non_canonical_signature))\b/i.test(why)) return 'The payment service could not match the signature to the paying account. If you switched accounts in the wallet while it asked, switch back to the account shown in Account. Nothing was paid: buy again.';
  if (/undeployed_smart_wallet/i.test(why)) return 'This smart account is not set up on the network yet, so the payment service cannot check its signature. Nothing was paid.';
  return why;
}
