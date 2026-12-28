// X402-live: every price r0 sells over x402, in one place. Base Sepolia (test network) only until the owner's MAIN2 GO.
// These are proposals; the owner sets the final numbers.
export const PRICES = {
  /** X402-check: one machine check of an enclave (no model is run; r0 pays only the vendor lookups) */
  check: { price: '$0.01', usd: 0.01 },
  /** X402-notary: one 32-byte hash in the next batch (usually within a minute) (shares the batch's transaction; gas under the daily cap) */
  notary: { price: '$0.01', usd: 0.01 },
  /** X402-report: one short report on a Base contract or address (chain reads + one Verified model call, about 3-6 credits) */
  report: { price: '$0.05', usd: 0.05 },
} as const;

/** Daily limits for paid jobs on the test network, per paying wallet and in total (USD of test USDC). */
export const JOB_LIMITS = { purchaseUsdMax: 0.05, walletUsdPerDay: 0.5, totalUsdPerDay: 5 } as const;
