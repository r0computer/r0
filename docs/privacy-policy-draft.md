# r0: privacy policy (DRAFT, needs legal review)

_Last updated: draft, v1. This is not legal advice. A lawyer must review it before launch, including operator identity, jurisdiction, and contact address._

## Short version

- We designed r0 so that **we cannot read your chats**. Your browser encrypts each message to an AI model running in a verified hardware enclave, after checking that enclave's attestation. Our servers only pass ciphertext along.
- **No account.** No email, no name, no phone number.
- Your **chat history stays on your device**, encrypted. We never receive it in readable form. If you turn on sync, we store only ciphertext that your devices alone can decrypt (deleted when you turn sync off with deletion, or after 90 days without use).
- **Payments are not linked to your chats** (blind-signed credits).
- **Demo mode is different:** while the app shows "Demo mode", answers come from a simulator on our server that could technically read messages. Do not send anything sensitive in demo mode.

## What we process, and why

| Data | Where | Why | Kept |
|---|---|---|---|
| Encrypted messages and answers | Passed through our relay and gateway to the AI provider | To deliver the service | Not stored. We cannot decrypt them |
| Your IP address | Our relay and our web server (nginx) access log | Delivery, abuse prevention, free-tier limits | nginx logs: per the server's log rotation (target: 14 days or less). The free-tier counter stores only a salted hash, rotated daily, in memory |
| Model chosen, message size, timing, token counts | Our gateway | Pricing, rate limits, capacity | Per-request log lines (event, model, status, duration, response bytes, credits; minute-precision time) in the gateway log. No IP, no content. The gateway removes lines older than 13 days from its own log every 6 hours, so none is older than 14 days |
| Credit tokens | Our gateway | Paying for messages | A hash of each spent token, to stop double spending |
| Wallet address and USDC payment | Base (real USDC, since 26 December 2026) or the Base Sepolia testnet (test USDC), public blockchains, x402 facilitator | Buying credits | Public onchain forever (that is how blockchains work). Not linked to your chats |
| Receipts (optional) | Our gateway, Base (Base Sepolia until 2026-12-21) | Proof that an answer came from a verified enclave | A salted hash of the chat (we cannot reverse it), model, time. Only a Merkle root goes onchain |
| Attestation checks | Your browser contacts Intel collateral service (pccs.phala.network) and, via our gateway, NVIDIA's attestation service | To verify the enclave | These services may see your IP (PCCS) or our server's IP (NVIDIA). No chat content |

We do **not** use cookies for tracking, analytics scripts, advertising, or third-party fonts.

## AI provider

Messages are processed by **NEAR AI Cloud** in Intel TDX + NVIDIA confidential-computing enclaves. The provider's own servers outside the enclave see only ciphertext and metadata (model, size, timing). See NEAR AI's privacy terms. Closed models (from companies that do not run in attested enclaves) are never offered.

## Limits of the protection

Hardware enclaves reduce trust; they do not remove it. Bugs inside the enclave software, hardware side channels, or a compromised chip vendor could expose messages. If our website code were maliciously changed, it could skip the checks. Details: `docs/security.md` and the "How it works" page in the app.

## Your choices

- **Delete all** (Settings) wipes the encrypted history and keys on your device.
- **Disappearing chats** delete themselves after 1 hour, 1 day, or 1 week.
- **Backup** gives you your history as a file encrypted in your browser with a passphrase only you know (disappearing chats are never included). A readable export is also available.
- We hold no personal data tied to you, so we cannot look you up, export, or delete "your account". There isn't one.

## Children

Not for children under 16.

## Contact

[operator name, address, email: TO BE FILLED IN BY A HUMAN]
