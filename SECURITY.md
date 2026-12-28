# Security

## Reporting a problem

Write to **legal@r0.computer** with "security" in the subject. Please describe what you did, what happened and which
build it was (the root in **Verify this app**, or `build-manifest.json`). Please do not open a public report before a fix
is live, and do not test against other users' data.

r0 is a small project. There is no paid bounty, and we do not promise a reply time. Please test only against your own
account, wallet and credits, or against a gateway you run yourself: never against other users, the
model providers, Coinbase or any other service.

## What matters most

- A way to make the app send text to something that did not pass its enclave check.
- A way for r0's servers, the relay or a provider's host to read a message, an answer, a synced chat or the local vault.
- A receipt, key log entry or enclave check that passes when it should not.
- A way to run script in the app, or to make it load code that is not in the published build.
- Credits that can be spent twice, taken, or linked to a person.
- Credits signed for a payment that did not arrive in full at r0's address, or a payment taken without credits.
- A payment request or a swap card that makes a wallet sign something other than what it shows.

## What r0 does not claim

Known limits and the threat list are in [docs/security.md](docs/security.md). For example: r0 runs both the relay and the
gateway today, and hardware enclaves can have flaws of their own. Credit purchases: Real USDC on Base since 26 December 2026. Test USDC on Base Sepolia also works, for trying.
Swaps from the chat stay on Base Sepolia.

The payment and credit code was reviewed by r0 itself, twice, by separate reviewers working from the code
(summary and open points in docs/security.md, "Self-review of payments and credits"). It has not had an outside review.

## Versions

Only the build that is live at app.r0.computer, the current downloads at docs.r0.computer and the newest `@r0computer`
packages on npm get fixes.
