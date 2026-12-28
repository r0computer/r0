# r0: architecture (v1)

Status: implemented and deployed at https://app.r0.computer (demo mode until a provider key is added).
Research inputs: `docs/research/{competitors,providers,licenses,near-attestation-notes}.md`.

## Decisions

| # | Decision | Why |
|---|---|---|
| D1 | **Primary provider: NEAR AI Cloud** (open-weight models in Intel TDX CVMs with NVIDIA confidential GPUs, dstack). | Attestation endpoint needs no key, allows CORS, takes a client nonce. The model key (Ed25519) is in the TDX `report_data`. Encryption (E2EE v4) ends **inside the model enclave**, not at a gateway. The provider also signs each answer (`/v1/signature`). We verified all of this on live data (`near-attestation-notes.md`). |
| D2 | **Fallbacks: Tinfoil, then Phala/RedPill.** Not implemented in v1. | Both support "proxy adds the API key but cannot decrypt". Encryption ends at their router or gateway enclave rather than the model, so the UI would have to say so. |
| D3 | **Content encryption = NEAR E2EE v4** (X25519 + HKDF-SHA256 + XChaCha20-Poly1305, AAD binds path, model, stream flag, client key; responses are sequence-numbered with an authenticated end marker). Our own implementation is on `@noble/*`. | It is interop-tested in both directions against the official MIT `@nearai/inference-sdk`. The demo enclave speaks the same protocol, so the app has a single code path. |
| D4 | **IP privacy = Oblivious HTTP (RFC 9458, chunked) via a relay.** The browser encrypts every API call (attestation fetch, chat, receipts, GPU check) to the **r0 gateway's** OHTTP key and sends it through the **relay**. | The relay sees IP + opaque bytes. The gateway sees requests but no IP. Standard formats (bhttp + chunked OHTTP) mean a third-party relay (Fastly or Cloudflare Privacy Gateway) can replace ours without app changes. The gateway also accepts `POST /api/gateway` for that. |
| D5 | **Credits = Privacy Pass type 2** (blind RSA-2048, RFC 9578/9474), using `@cloudflare/privacypass-ts`. Blind signing runs on native OpenSSL RSA in the gateway. | The purchase (x402 USDC payment or free tier by IP) cannot be linked to spending. Tests prove the server view at redemption shares no value with the issuance view, and that every token is consistent with every purchase. |
| D6 | **Payments = x402 v2 "exact" scheme.** Real USDC on Base (eip155:8453, CDP facilitator, routes under `/credits/base/`) since 26 December 2026, behind the MAIN2 switch (`allowMainnet` is set only for those routes). Test USDC on Base Sepolia (eip155:84532) also works, for trying. | No account needed; the wallet signs an EIP-3009 authorization. |
| D7 | **History only on the device**: AES-256-GCM in IndexedDB with a key from a passkey (WebAuthn PRF), a wallet signature, or a non-extractable device key. | Nothing to breach on the server. |
| D8 | **Onchain**: `R0AttestationRegistry` (offchain-verified records, plus an onchain Automata DCAP path) and `R0ReceiptAnchor` (Merkle roots of receipt hashes). Base mainnet since 2026-12-21 (owner set in the constructor, the server key may only record and anchor, at most 0.002 ETH a day); Base Sepolia before that, kept as history. | Public, timestamped record of which enclaves were verified, and anchoring for receipts. Deployed on Base Sepolia 2026-12-20 (registry 0x960fbb82430dc8b908d8413f8e0b5ca482b6e3ef, anchor 0x0f1a3f0e73a25529cb7dc5c2f5b3e7ba96702023, source exact match on Sourcify); receipt batches anchored hourly under a gas cap (on Base mainnet one round a minute since 2026-12-28, ANCHOR-1min). |
| D9 | **Gateway = plain `node:http`**, bundled with esbuild, run by pm2 on 127.0.0.1:8787 behind nginx `/api/`. | Small attack surface; no framework. Content-free logger (whitelisted keys only). |
| D10 | **Own UI** (Preact + Vite, MIT). open-webui was rejected (branding clause), as were lobe-chat (licence) and nearai/private-chat (PolyForm Strict). | Licence rules. |

## Data flow

```
 Browser (PWA)                       r0 server (one VM)                           NEAR AI Cloud (TEEs)              Intel / NVIDIA
 ─────────────                       ─────────────────────────────────            ────────────────────              ──────────────
 1. nonce N (random)
 2. OHTTP[ GET /attest/report?model&N ] ──► nginx ──► RELAY ──(blob, no IP)──► GATEWAY ──► GET /v1/attestation/report ──► model CVM: TDX quote(report_data = ed25519 key ‖ N),
                                                                                                                       NVIDIA evidence(N), event log, compose, deploy log
 3. verify in browser:  Intel DCAP sig (collateral from PCCS) ◄───────────────────────────────────────────────────────────────── pccs.phala.network (Intel-signed data)
                        NVIDIA EAT JWT (via OHTTP /attest/nras) ◄── GATEWAY forwards evidence ─────────────────────────────────── nras.attestation.nvidia.com
                        nonce, key binding, RTMR replay, compose hash, deploy log, debug off
 4. E2EE-v4( messages, docs ) to the attested model key
 5. OHTTP[ POST /v1/chat  x-r0-credits: blind tokens, envelope ] ──► RELAY ──► GATEWAY: redeem tokens, add API key ──► model CVM decrypts, infers,
                                                                                                                       encrypts answer (per-chunk AEAD)
 6. ◄── chunked OHTTP stream ◄──── RELAY ◄──── GATEWAY ◄──── encrypted SSE ◄────────────────────────────────────────────┘
 7. decrypt, check sequence + end marker; receipt: OHTTP[ GET /v1/signature, POST /receipts{salted hash} ] ──► GATEWAY signs + Merkle batch
                                                                                                                 └──► Base: R0ReceiptAnchor.anchor(root)
 Credits:  POST /api/credits/free (direct, IP-limited) or /api/credits/base/buy (x402, real USDC on Base) or /api/credits/buy (x402, test USDC on Base Sepolia; also /<pack>, described in /api/openapi.json) ──► blind signatures
 History:  IndexedDB, AES-256-GCM, key from passkey PRF / wallet signature / device key (never leaves the device)
```

## Who can see what

| Data | Browser / user | Relay (r0, v1) | Gateway (r0) | nginx access log (r0) | NEAR gateway TEE | NEAR model TEE | Intel PCCS / NVIDIA NRAS | Base (public) |
|---|---|---|---|---|---|---|---|---|
| Prompt, answer, document text | yes | no | **no** (ciphertext only) | no | no (ciphertext) | **yes (inside enclave)** | no | no |
| User IP address | yes | **yes** | no | **yes** (IP + path `/api/relay`, time) | no (sees r0's IP) | no | PCCS: yes (collateral fetch, no content) | no |
| Which model, message size, timing | yes | size + timing | yes | size + timing | yes | yes | no | no |
| Token usage numbers | yes | no | yes (plaintext `usage` in NEAR envelope) | no | yes | yes | no | no |
| Credit tokens | yes | no | yes (verifies, stores sha256(nonce)) | no | no | no | no | no |
| Payment (wallet address, amount) | yes | n/a | yes (x402 purchase is direct) | IP + path | no | no | no | yes (USDC transfer) |
| Link payment ↔ chats | | | **no** (blind signatures) | | | | | |
| Chat history | yes (encrypted at rest) | no | no | no | no | no | no | no |
| Receipt | yes | no | salted content hash + metadata | no | no | no | no | Merkle root only |
| Attestation (quote, measurements) | yes | no | yes | no | yes | yes | quote/FMSPC | measurement + quote hash |

Notes on the table:
- **Relay and gateway are run by the same operator in v1.** The IP/content split holds technically (two components; the gateway function is called without the IP; neither logs IPs or bodies), but a malicious r0 could change its code to join them. Fix: point the app at a third-party OHTTP relay (`relayUrl` in `packages/app/src/lib/api.ts`; the gateway already serves `/api/gateway` and `/api/ohttp-keys`).
- NEAR's gateway TEE could see request metadata. It cannot see content, because E2EE v4 terminates in the model TEE.
- Direct calls (`/api/config`, `/api/registry`, `/api/credits/*`, `/api/receipts/batches` from a receipt check) show IP + path to r0. None carry content.

## Components (code map)

| Path | What |
|---|---|
| `packages/attest/src/near.ts` | NEAR report verifier: DCAP, nonce, key binding, OHTTP key signature, RTMR replay, compose hash, deploy-log quote, GPU nonce, registry match |
| `packages/attest/src/{dcap,tdx,dstack,der,nvidia}.ts` | Intel quote checks (`@phala/dcap-qvl`, pinned Intel root), TDX parsing, event-log replay, NVIDIA NRAS JWT verification (pinned NVIDIA cert) |
| `packages/attest/src/e2ee.ts` | NEAR E2EE v4 client + server (demo enclave) |
| `packages/attest/src/{ohttp,bhttp,client}.ts` | RFC 9458 (+ chunked draft) and RFC 9292; relay client, `privateChat()` |
| `packages/attest/src/{credits,receipt,mock}.ts` | Privacy Pass client; receipts + Merkle; demo enclave report |
| `packages/gateway/src/*` | `app.ts` routes, `http.ts`, `ohttpLayer.ts`, `credits.ts` issuer, `x402.ts`, `receipts.ts`, `chain.ts`, `registryWatch.ts`, `upstream/{near,mock}.ts`, `log.ts` |
| `packages/app/src/*` | PWA: vault, verify badge/sheet, chat, docs, disappearing chats, credits, receipts, verify page |
| `contracts/` | `R0AttestationRegistry.sol`, `R0ReceiptAnchor.sol`, Foundry tests, deploy script |
| `mobile/` | Capacitor wrapper (Android) |

## Modes

- **Demo mode** (no `~/work/.secrets/provider.env`): `MockUpstream` is a simulated enclave in the gateway process. Its "quote" is an Ed25519 signature by a gateway-held key. The badge reads "Demo mode: not private", a banner is shown on every screen, and receipts carry `demo: true`.
- **Live mode**: starts automatically when `NEAR_API_KEY` is in `provider.env`. Only candidates whose report contains a model attestation are listed (checked hourly). If none pass, the gateway stays in demo mode.

## Pricing (v1)

1 credit = 0.001 USDC. Per message: Qwen 3.6 35B A3B 1 credit, Qwen 3.8 27B and GLM 5.3 Flash 2, DeepSeek V4.1 Flash 3; other models are priced from the provider's token prices (docs/models.md). Each started 64 KiB of encrypted request beyond the first 64 KiB adds the price of about 16,384 input tokens (at least 1 credit), which covers documents.
Free tier: 20 credits per IP (IPv6: per /64) per day, 10,000 for everyone together (26-27 Dec 2026 UTC: 5 grants of 20 per address, 50,000 in total, set by R0_FREE_BOOST_* and ending by itself). Packs: 100 credits / $0.10, 500 / $0.50, 1000 / $1.00 (real USDC on Base, or test USDC on Base Sepolia for trying).
NEAR list prices (per 1M tokens): Qwen3.8-27B $0.04 in / $1.35 out, DeepSeek V4.1 Flash $0.30 / $1.20. A typical 2k-in / 700-out message costs about $0.001–0.002.
Output is capped per model (`max_tokens`). The gateway also stops streams after about 1.25 × that many encrypted events, since it cannot read `max_tokens` inside the ciphertext.
