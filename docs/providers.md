# Inference providers

Updated 2026-12-21. r0 lists a model only when two things hold: (1) your device checks the model's hardware attestation itself (chip vendor signature, your fresh nonce, the encryption key in the signed report), and (2) your device's encryption ends **inside the model's enclave**, not in a gateway or router in front of it. r0's gateway adds the provider API key and bills, and never sees your message.

The research behind this page: `~/work/research/p6-chutes-phala.md`, `~/work/research/p6-providers-survey.md`, `docs/research/providers.md`.

## Summary

| Provider | Encryption from your device ends in | Hardware | Browser can verify | Key can sit outside the ciphertext | Verdict in r0 |
|---|---|---|---|---|---|
| NEAR AI Cloud | the model enclave (E2EE v4) | Intel TDX (some AMD SEV-SNP) + NVIDIA | yes | yes | **live** (models in docs/models.md) |
| Chutes (direct) | the model instance (ML-KEM-768, then ChaCha20-Poly1305) | Intel TDX + NVIDIA (AMD SEV-SNP announced) | yes (public evidence, CORS) | yes | **live** |
| Tinfoil | the provider's router enclave, which checks and forwards to model enclaves | AMD SEV-SNP / Intel TDX + NVIDIA | yes (collateral included) | yes (documented) | **live**, partly verified while its AMD firmware is below r0's floor |
| Phala / RedPill | the provider's gateway enclave ("aggregator") | Intel TDX | yes | yes | not listed: encryption does not end in the model enclave |
| CONFSEC (OpenPCC) | the model's compute node | AMD SEV-SNP / Intel TDX + NVIDIA, key in a TPM | needs a browser port | partly (anonymous credits) | candidate; needs commercial access and a browser client |
| Confidential AI | a router enclave that forwards plaintext | Intel TDX | yes | no (key inside the tunnel) | not listed |
| Privatemode | the worker | SEV-SNP / TDX + NVIDIA | attestation needs a key | undocumented | not listed |
| Cocoon (Telegram) | a proxy enclave that re-encrypts | Intel TDX | no browser client, no client nonce | no | not listed |
| Super Protocol | TLS into the cluster; router sees plaintext | no vendor-rooted quote served | no | no | not listed |
| AntSeed | the seller node, which may forward to an unattested provider | mixed | n/a | n/a | not listed (client licence GPL) |
| Nillion nilAI | plain TLS; key and nonce not bound | | no | no | not listed |
| Azure confidential inferencing | an OHTTP gateway in the GPU VM | | | | no chat models (speech only) |
| OpenSecret / Maple, Secret AI, Venice | enclave of another layer, or TLS only | | | | not listed |

## Chutes (direct)

- **Fetch limit (measured 2026-12-21).** The evidence route allows one fetch per model and minute per key (429 with retry-after); models are independent. A fetch takes 5 to 15 s because the answer holds every instance. `packages/gateway/src/upstream/evidenceDesk.ts` keeps one window per model and lets devices that wait share one report: its nonce is a Merkle root over their nonces, and each device checks its own path (`packages/attest/src/nonceBatch.ts`). A request is held at most 28 s; after that the answer says when to ask again, and the app, the command line and r0's own rounds wait and retry. A limit never counts as a failed check.

- **How it attests.** `GET https://api.chutes.ai/chutes/{chute_id}/evidence?nonce=<64 hex>` needs no key and allows CORS. Each instance returns an Intel TDX quote, NVIDIA GPU evidence and its certificate. The quote's `report_data[32:64]` is the SHA-256 of the certificate's public key. `report_data[0:32]` binds our nonce and the instance's ML-KEM-768 key: on VM images before 1.6.0 it is `SHA256(nonce_hex || e2e_pubkey_b64)`; from 1.6.0 it also binds the chute id, its configuration and the GPU and NVSwitch evidence. The provider publishes the expected MRTD and RTMR values for each VM image version.
- **What r0 checks.** Intel's signature to Intel's root, debug off, the measurements against the published list, our nonce and the instance key in `report_data`, the certificate binding, NVIDIA's GPU check with our nonce, and the r0 engine block list. On images before 1.6.0 the report does not say which model runs; r0 shows that as a note on the check ("which model runs is stated by the provider, not measured"). From 1.6.0 the chute id is in the signed report.
- **Encryption.** The device encapsulates to the verified instance's ML-KEM-768 key, derives a key with HKDF-SHA256 and seals the request with ChaCha20-Poly1305. The answer is encrypted to a fresh response key the device sends inside the encrypted request; streamed chunks are encrypted one by one. The stream format has no sequence numbers (random chunk nonces, no associated data). r0's client rejects repeated chunks, asks for a running token count in every chunk inside the encrypted body (`stream_options: {include_usage: true, continuous_usage_stats: true}`), refuses a count that goes backwards (a chunk without it is passed on, because one instance, Kimi K3, left it out of some chunks on 2026-12-23; that answer then does not count as fully counted), and requires the encrypted end marker and a finish reason, so a cut answer shows as incomplete and a moved chunk is refused. Checked live on 2026-12-23 with two instances (Inkling 2 Mini, Qwen4 35B): 52 of 52 and 56 of 56 encrypted chunks carried the count, never backwards. A whole chunk dropped in the middle is still NOT noticed: chunks hold different numbers of tokens, so a gap in the count proves nothing; the provider's front servers or r0's gateway could do that (they cannot read or change a chunk). Two chunks with the same count could also swap unnoticed. The check panel of every Chutes answer says what held ("Answer order"): "pass" when every chunk was counted, "pieces carry no numbers" otherwise.
- **What r0's gateway sees.** The chute and instance ids, sizes, and the token counts the provider returns in the clear for billing. Never the text.
- **What stays trusted.** The provider's chute code and a closed runtime library inside the enclave, and which weights are loaded (not measured). The machines are run by independent operators.
- **Client code.** The protocol is reimplemented in r0 from the provider's public, MIT-licensed clients and checked against their known-answer test vectors. No upstream code is copied.
- **Sign-up.** An account with an API key; payment by TAO deposit confirmed; card and USDC not confirmed. Optional: ask the provider for the role that lifts the 5-instance discovery limit.
- **Models r0 lists (TEE, chat, open weights), each only while r0's own check passes; listed since 2026-12-20, current list in models.md.** DeepSeek V4.1 Flash 1214, Kimi K3, GLM 5.2, GLM 5.1, Qwen4 35B A3B, Qwen3.8 27B, Qwen3.6 27B, Qwen3.5 27B, Inkling 2 Mini, SN120 I 9B. Most read images. Never listed: uncensored, "heretic" or abliterated variants; models without a TEE; models whose weights are not public; ids under google/ and other closed-model prefixes (r0's model policy, applied to the provider's own id).

## Tinfoil

Built on 2026-12-19 (attestation check, body encryption with a hybrid post-quantum key, failover). Encryption ends in the provider's router enclave, whose published, signed code checks each model enclave before forwarding; r0 labels this in the picker. Answers are live since 2026-12-20. The gateway cannot read an encrypted request, so it sends the paid model, the output limit and one answer per request as headers that the router enforces on the body it opens (documented in Tinfoil's proxy guide; checked in the source of the attested release v0.0.193).

## What the owner needs to do

1. Nothing for Chutes and Tinfoil: both keys are in place and their models answer (2026-12-20).
2. Optional: ask CONFSEC about API access for a small operator.
