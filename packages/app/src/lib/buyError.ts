// NIGHT-2m: a purchase the payment service refused showed its code word: "payment invalid:
// invalid_exact_evm_insufficient_balance". The reasons a user can do something about become a plain sentence; others
// stay as they are. Each sentence says nothing was paid, which is true for every refusal before settlement.
export function plainBuyError(why: string, net: 'test' | 'main', signS?: number): string {
  const usdc = net === 'test' ? 'test USDC on Base Sepolia' : 'USDC on Base';
  if (/insufficient_(balance|funds)/i.test(why)) return `Your wallet does not hold enough ${usdc} for this pack. Nothing was paid.${net === 'test' ? ' Free test USDC comes from Circle\'s faucet (faucet.circle.com, pick Base Sepolia); then buy again.' : ' Add USDC on Base to the wallet, then buy again.'}`;
  if (/nonce_already_used/i.test(why)) return 'This payment was already used once. Nothing more was paid: buy again for new credits.';
  // NIGHT-2ag: r0's own check words ('expired', 'not valid yet', 'valid for too long') as well as the facilitator's codes.
  // A signature is good for 5 minutes from the device clock: a wallet that took longer is said as such, not the clock.
  if (/valid_before|payment invalid: expired\b/i.test(why)) {
    if (signS !== undefined && signS >= 240) return `The wallet took ${Math.round(signS / 60)} minutes to sign, and a signed payment is good for 5 minutes. Nothing was paid: buy again and approve in the wallet within 5 minutes.`;
    return 'The payment arrived already expired: the clock on this device is probably slow. Set the date and time to automatic, reload r0, then buy again. Nothing was paid.';
  }
  if (/valid_after|payment invalid: (not valid yet|valid for too long)\b/i.test(why)) return 'The payment service refused the time window of the payment: the clock on this device is probably fast. Set the date and time to automatic, reload r0, then buy again. Nothing was paid.';
  if (/network_mismatch/i.test(why)) return `The wallet signed for another network, not ${net === 'test' ? 'Base Sepolia' : 'Base'}. Nothing was paid.`;
  // NIGHT-2ae: a signature the service could not match to the paying account (most often an account switched in the
  // wallet while it asked); the device check stops the plain case before sending, this covers the rest
  if (/(invalid_exact_evm_(signature|failed_to_verify_signature|failed_to_parse_signature|non_canonical_signature))\b/i.test(why)) return 'The payment service could not match the signature to the paying account. If you switched accounts in the wallet while it asked, switch back to the account shown in Account. Nothing was paid: buy again.';
  if (/undeployed_smart_wallet/i.test(why)) return 'This smart account is not set up on the network yet, so the payment service cannot check its signature. Nothing was paid.';
  return why;
}
