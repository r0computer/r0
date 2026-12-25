# Models

Generated 2026-12-25 11:36 UTC by `tools/models-report.ts` from NEAR AI Cloud's full catalog
(65 models, every page of `/v1/model/list`). Each candidate's attestation was fetched with a fresh
random nonce and run through r0's full check, the same code the browser runs: Intel TDX quote and its chain to
Intel's root, debug off, nonce, key binding, boot log replay, containers, NVIDIA GPU evidence through NVIDIA's
attestation service, and r0's inference engine policy.

The gateway repeats this at start and every hour, so a model that starts verifying appears in the app without a
deploy and a model that stops verifying disappears. The browser checks the enclave again before every chat. This
file is a snapshot; regenerate it with the command at the top of the tool.

Tinfoil and Chutes are listed in their own sections, kept as they are when this file is made again.

Rules, applied before any attestation is fetched: no closed models (anthropic/, openai/, google/, x-ai/ and other
closed names, see `packages/attest/src/modelPolicy.ts`), nothing the catalog marks as proxied to a third-party API
(`providerType: external`, for example `deepseek/deepseek-v4.1-flash`), no "abliterated" variants (safety training
removed), and chat models only. The catalog's own `verifiable` flag is not trusted: only r0's check counts.

## NEAR AI Cloud: offered now (7)

| Model | Kind | Context | Credits per message | Credits per extra 64 KiB |
|---|---|---|---|---|
| `deepseek-ai/DeepSeek-V4.1-Flash-1017` | chat, reads images | 1024K | 3 | 5 |
| `deepseek-ai/DeepSeek-V4.1-Flash-1214` | chat, reads images | 1024K | 3 | 5 |
| `moonshotai/kimi-k3.1-pro` | chat, reads images | 1024K | 19 | 33 |
| `Qwen/Qwen3.6-35B-A3B-FP8` | chat | 256K | 1 | 3 |
| `Qwen/Qwen3.8-27B` | chat, reads images | 256K | 2 | 1 |
| `Qwen/Qwen3-VL-30B-A3B-Instruct` | chat, reads images | 16K | 2 | 3 |
| `z-ai/glm-5.3-flash` | chat, reads images | 1024K | 2 | 2 |

Also verified and offered outside the chat list: `black-forest-labs/FLUX.2-klein-4B` (image generation), in the app's image tool.

Prices: 1 credit = 0.001 USDC. Models r0 already offered keep their published price; others are priced from the
provider's token prices for a message of 2,000 tokens in and 1,500 out, rounded up. Each started 64 KiB of
request beyond the first costs the input price of about 16,384 tokens, rounded up (at least 1 credit).

Models on AMD SEV-SNP (dstack format) are checked in full (AMD signature, launch measurement, app identity, GPUs)
and listed since 2026-12-20, after end-to-end encrypted test messages to DeepSeek V4.1 Flash 1214 and Kimi K3.1 Pro
decrypted on the sending machine. Their warnings (no signed deploy log on AMD; containers next to the model) show in
the app.

### Which weights the NEAR enclaves name (checked 2026-12-22)

The answer's Model row reads these from the compose file measured at boot or from a deploy-log entry whose file hash the enclave signed (`packages/attest/src/weightsPin.ts`). The weight files themselves are downloaded inside the enclave from Hugging Face and are not hashed by r0.

| r0 id | Weights named (Hugging Face repo at revision) | Source | Note |
|---|---|---|---|
| `deepseek-ai/DeepSeek-V4.1-Flash-1017` | `deepseek-ai/DeepSeek-V4.1-Flash-1017` at `1bae0e1` | signed deploy log | |
| `deepseek-ai/DeepSeek-V4.1-Flash-1214` | `deepseek-ai/DeepSeek-V4.1-Flash-1214` at `1589eba` | measured at boot (AMD) | |
| `moonshotai/kimi-k3.1-pro` | `NEAR-AI/Kimi-K3.1-Pro-Mixed3b2b-NVFP4` at `b1ec0d1` | measured at boot (AMD) | quantized by NEAR (NVFP4) |
| `Qwen/Qwen3.6-35B-A3B-FP8` | `Qwen/Qwen3.6-35B-A3B-FP8` at `95a723d` | signed deploy log | FP8 |
| `Qwen/Qwen3.8-27B` | `Qwen/Qwen3.8-27B-FP8` at `017b9c7` | signed deploy log | FP8 build of the named model |
| `Qwen/Qwen3-VL-30B-A3B-Instruct` | `Qwen/Qwen3-VL-30B-A3B-Instruct-FP8` at `d9748a5` | signed deploy log | FP8 build of the named model |
| `z-ai/glm-5.3-flash` | `graphistry/GLM-5.3-Flash-W4AFP8` at `99f1fa7` | signed deploy log | third-party 4-bit quantization |

The same enclaves also serve adapters (LoRA) under other names, including "abliterated" ones with safety training removed; r0 lists none of them, and a model name that maps to an adapter gets a warning. Tinfoil and Chutes: "Named by the provider, not proven".

## Tinfoil (8 chat models)

Tinfoil's list is read from its attested router (`/v1/models` on the host the router attestation names) every hour.
r0 offers only the models below, and only while the router's check passes; at the moment they are "Partly verified"
because the AMD firmware lacks the AMD-SB-3059 fix (see security.md). Generated 2026-12-22 from
`TINFOIL_CANDIDATES` in packages/gateway/src/upstream/tinfoil.ts.

| r0 id | Weights | Kind | Context | Credits per message | Credits per extra 64 KiB |
|---|---|---|---|---|---|
| `tinfoil/deepseek-v4-1-flash-1214` | deepseek-ai/DeepSeek-V4.1-Flash-1214 | chat | 128K | 3 | 10 |
| `tinfoil/gpt-oss-120b` | openai/gpt-oss-120b | chat | 128K | 1 | 3 |
| `tinfoil/gemma4-31b` | google/gemma-4-31B-it | chat, reads images | 128K | 2 | 7 |
| `tinfoil/deepseek-v4-1-flash` | deepseek-ai/DeepSeek-V4.1-Flash-1017 | chat | 128K | 3 | 10 |
| `tinfoil/glm-5-3` | zai-org/GLM-5.3 | chat | 128K | 13 | 30 |
| `tinfoil/kimi-k3-1-pro` | moonshotai/Kimi-K3.1-Pro | chat | 128K | 38 | 66 |
| `tinfoil/inkling-2-small` | thinkingmachines/Inkling-2-Small | chat, reads images, **experimental** | 128K | 3 | 5 |
| `tinfoil/llama3-3-70b` | meta-llama/Llama-3.3-70B-Instruct | chat | 128K | 8 | 29 |

Inkling 2 Small is listed since 2026-12-22 after two live checks (a text and an image answer). Tinfoil marks it
experimental; the picker shows that word next to it. Not listed: `gpt-oss-safeguard-120b` (a classifier, not a chat
model). Gemma 4 31B reads images since 2026-12-22, after one live image check (a small picture, the right answer).

## Chutes (10 chat models)

Chutes' public catalog is read every hour. r0 considers a model only if the catalog marks it as running in a TEE
(`confidential_compute`), its weights are published, it is not a closed model under r0's model policy, and it is
not an uncensored, "heretic" or abliterated variant (`chutesCandidate` in packages/gateway/src/upstream/chutes.ts).
It is then listed only while r0's own check of a live instance passes: Intel TDX quote to Intel's root, debug off,
measurements against the provider's published image list, our nonce and the instance's ML-KEM-768 key in the
report, and NVIDIA's GPU check (`chutesListable`). Your device encrypts to that instance key, so encryption ends
inside the model's enclave. Notes the check panel shows for this provider: on older VM images which model runs is
stated by the provider, not measured; the chute code is loaded after boot and not measured; and answer chunks
carry no sequence number (see providers.md). Snapshot of the list on 2026-12-22 (the price follows the provider's
catalog, so it can change without a deploy):

| r0 id | Weights | Kind | Context | Credits per message |
|---|---|---|---|---|
| `chutes/moonshotai/Kimi-K3-TEE` | moonshotai/Kimi-K3 | chat, reads images | 1M | 14 |
| `chutes/Qwen/Qwen3.8-27B-TEE` | Qwen/Qwen3.8-27B | chat, reads images | 256K | 2 |
| `chutes/Qwen/Qwen4-35B-A3B-TEE` | Qwen/Qwen4-35B-A3B | chat, reads images | 1M | 1 |
| `chutes/zai-org/GLM-5.1-TEE` | zai-org/GLM-5.1 | chat | 198K | 7 |
| `chutes/deepseek-ai/DeepSeek-V4.1-Flash-1214-TEE` | deepseek-ai/DeepSeek-V4.1-Flash-1214 | chat, reads images | 1M | 3 |
| `chutes/Qwen/Qwen3.5-27B-TEE` | Qwen/Qwen3.5-27B | chat, reads images | 256K | 3 |
| `chutes/Qwen/Qwen3.6-27B-TEE` | Qwen/Qwen3.6-27B | chat, reads images | 256K | 4 |
| `chutes/zai-org/GLM-5.2-TEE` | zai-org/GLM-5.2 | chat | 1M | 7 |
| `chutes/thinkingmachines/Inkling-2-Mini-TEE` | thinkingmachines/Inkling-2-Mini | chat, reads images | 256K | 1 |
| `chutes/sn120/SN120-I-9B-TEE` | affine-sn120/Affine-I-9B | chat, reads images | 256K | 1 |
| `chutes/google/gemma-4-26B-A4B-it-TEE` | google/gemma-4-26B-A4B-it | chat, reads images | 256K | 1 |

Gemma 4 26B A4B was added on 2026-12-23: its catalog id starts with `google/`, which r0's model policy refused as a
closed Google model, although Google publishes the Gemma weights. The policy now lets plain `google/gemma-*` names
through (never Gemini or another closed name); listing still needs the full check above. The same day r0 pinned the
provider's VM image 1.6.1 (its instance runs it, and the provider asks every server to move to 1.6.1 by 2026-12-31).
On 2026-12-24 r0 also pinned 1.6.2 (released 2026-12-23, now the upgrade target; a Kimi K3 instance was already on it).
`google/gemma-4-31B-turbo-TEE` and `Amazon-FMR/Ergo-TEE` are not listed: no published weights.


## Shielded (24 models, invite-only, not verified in hardware)

These are NOT enclave models and never carry the green badge. They run at providers that read the text, reached through
OpenRouter on endpoints listed as zero data retention with no safety retention (`safety_retention: false` in
https://openrouter.ai/api/v1/endpoints/zdr, re-read every hour by the gateway). Personal details are swapped for
placeholders on the device first. See docs.r0.computer/shielded.html. Listed since 2026-12-22 for invited users only.

Live test 2026-12-22 (tools/shielded-smoke.ts, one message each through the gateway's own Shielded code; the outgoing body
held `[PERSON_1]`, `[EMAIL_1]`, `[PHONE_1]` and none of the real values in all 12):

| Model | Strict ZDR endpoints | Live test |
|---|---|---|
| anthropic/claude-opus-5.5 | amazon-bedrock, google-vertex/global | ok, name restored |
| anthropic/claude-sonnet-5.6 | google-vertex/global, amazon-bedrock | ok, name restored |
| anthropic/claude-haiku-5.5 | google-vertex/global, amazon-bedrock | ok, name restored |
| openai/gpt-6.1-sol | azure (pinned) | ok, name restored |
| openai/gpt-6.1-terra | azure (pinned) | ok, name restored |
| openai/gpt-6-luna | azure (pinned) | ok, name restored |
| x-ai/grok-4.7 | google-vertex/global, amazon-bedrock/global, xai/zdr, xai/zdr/priority | ok, name restored |
| x-ai/grok-4.6 | xai/zdr, xai/zdr/priority | ok, name restored |
| mistralai/mistral-large-4-0 | mistral/zdr | ok, name restored |
| meta-llama/llama-4-maverick | parasail/fp8 | answered, but read the placeholder as a missing name and asked for it |
| qwen/qwen3.8-2.4t-a95b | modal, fireworks | ok, name restored |
| deepseek/deepseek-v4-pro | 19 hosts (DeepInfra, Azure, Relace, ...) | ok at the app's 4,096-token limit (18 s of thinking first); with 300 tokens it ran out while thinking |
| openai/gpt-6-astra | azure (pinned) | ok, name restored (added 2026-12-22, S1-look) |
| mistralai/mistral-5-flash | mistral | ok, name restored |
| meta/muse-spark-open | baseten, fireworks, modal, nebius, together | 503 first, then ok; it wrote the note without the name |
| z-ai/glm-5.4 | 9 hosts | ok, name restored |
| minimax/minimax-m4 | fireworks, modal | ok, name restored |
| xiaomi/mimo-v2.6-pro | deepinfra, inworld, primalabs | ok, name restored |
| tencent/hy4 | deepinfra, together | ok, name restored |
| cohere/command-a-plus | cohere | ok, name restored |
| nvidia/nemotron-3-ultra-550b-a55b | baseten, deepinfra, kt | ok, name restored |
| reflection/beam-1.0-501b-a23b | 6 hosts | ok, name restored |
| prime-intellect/intellect-4 | primeintellect | thought past 1,500 tokens first; ok at 4,096, name restored |
| amazon/ergo-1.0 | amazon-bedrock and 5 more | ok, name restored |

Left out: google/gemini-* (every chat endpoint keeps a safety copy since 2026-10-18; only the classifier
gemini-decision-2 is strict), models r0 serves Verified, abliterated models, anthropic/claude-opus-5.6 (no strict ZDR endpoint yet), stepfun/step-5 (502 twice). OpenRouter has no audited or "verified" ZDR
label (checked 2026-12-22): the UI says "the provider states it keeps nothing" and never "audited".

## Checked but not listed yet

Some open chat models run in enclaves r0 checks but does not list yet. r0 does not list a model on the
provider's word:

- Models NEAR AI Cloud runs at a second TEE provider (backend `chutes`: `moonshotai/kimi-k3`, `moonshotai/kimi-k2.6`,
  `deepseek/deepseek-v3.2`): r0 now checks their evidence fully (Intel TDX quote, our nonce, the enclave's
  post-quantum ML-KEM-768 key, the VM image against published values pinned in r0, 8 NVIDIA GPU reports). They
  are still not listed: the provider's gateway encrypts the message to that key itself, so the message is readable
  inside the provider's gateway before it reaches the model enclave, and the model's code and weights are loaded
  after boot and not measured. r0 lists a model only when your device's encryption ends inside the model enclave.
- `z-ai/glm-5.3` (backend `tinfoil`): the provider returned an error for its attestation when this file was made.

## Every catalog model

| Model | Kind | Backend | TEE verified by r0 | Why |
|---|---|---|---|---|
| `anthropic/claude-fable-5` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `anthropic/claude-fable-5-1` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `anthropic/claude-fable-5-2` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `anthropic/claude-haiku-4-5` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `anthropic/claude-haiku-5-5` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `anthropic/claude-opus-4-6` | chat | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `anthropic/claude-opus-4-7` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `anthropic/claude-opus-4-8` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `anthropic/claude-opus-5` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `anthropic/claude-opus-5-5` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `anthropic/claude-opus-5-6` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `anthropic/claude-sonnet-4-6` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `anthropic/claude-sonnet-5` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `anthropic/claude-sonnet-5-5` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `anthropic/claude-sonnet-5-6` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `black-forest-labs/FLUX.2-klein-4B` | image generation | vllm | yes | attestation verified (full check) |
| `deepseek-ai/DeepSeek-V4.1-Flash-1017` | chat, reads images | vllm | yes | attestation verified (full check) |
| `deepseek-ai/DeepSeek-V4.1-Flash-1017-abliterated` | chat, reads images | vllm | no | variant with its safety training removed (abliterated): not offered |
| `deepseek-ai/DeepSeek-V4.1-Flash-1214` | chat, reads images | vllm | yes, with warnings | attestation verified with warnings (shown in the app) |
| `deepseek-ai/DeepSeek-V4.1-Flash-1214-abliterated` | chat, reads images | vllm | no | variant with its safety training removed (abliterated): not offered |
| `deepseek/deepseek-v4.1-flash-1017` | chat, reads images | external | no | proxied to a third-party API: runs outside any enclave r0 can check |
| `google/gemini-2.5-flash-lite` | chat | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `google/gemini-3.1-flash-lite` | chat | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `google/gemini-3.5-flash-lite` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `google/gemini-3.8-flash` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `google/gemini-4-carbon` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `google/gemini-4-hydrogen` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `google/gemini-4-neon` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `google/gemini-helium` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `levanto/sage2` | other | external | no | not a chat model (other) |
| `levanto/sage-2` | other | external | no | not a chat model (other) |
| `moonshotai/kimi-k3` | chat, reads images | chutes | no | no attestation report (provider returned 503) |
| `moonshotai/kimi-k3.1-pro` | chat, reads images | vllm | yes, with warnings | attestation verified with warnings (shown in the app) |
| `moonshotai/kimi-k3.1-pro-abliterated` | chat, reads images | vllm | no | variant with its safety training removed (abliterated): not offered |
| `openai/gpt-4.1` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `openai/gpt-4.1-mini` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `openai/gpt-5.1` | chat | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `openai/gpt-5.2` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `openai/gpt-5.4` | chat | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `openai/gpt-5.4-mini` | chat | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `openai/gpt-5.4-nano` | chat | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `openai/gpt-5.5` | chat | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `openai/gpt-5.6-luna` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `openai/gpt-5.6-sol` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `openai/gpt-5.6-terra` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `openai/gpt-6.1-sol` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `openai/gpt-6.2-astra` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `openai/gpt-6.2-sol` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `openai/gpt-6.3-astra` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `openai/gpt-6-astra` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `openai/gpt-6-luna` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `openai/gpt-6-sol` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `openai/privacy-filter` | classifier | vllm | no | not a chat model (classifier) |
| `openai/whisper-large-v3` | speech to text | vllm | no | not a chat model (speech to text) |
| `Qwen/Qwen3.6-35B-A3B-FP8` | chat | vllm | yes | attestation verified (full check) |
| `Qwen/Qwen3.8-27B` | chat, reads images | vllm | yes | attestation verified (full check) |
| `Qwen/Qwen3.8-27B-abliterated` | chat, reads images | vllm | no | variant with its safety training removed (abliterated): not offered |
| `Qwen/Qwen3-Embedding-0.6B` | embedding | vllm | no | not a chat model (embedding) |
| `Qwen/Qwen3-Reranker-0.6B` | reranker | vllm | no | not a chat model (reranker) |
| `Qwen/Qwen3-VL-30B-A3B-Instruct` | chat, reads images | vllm | yes | attestation verified (full check) |
| `typesafe/jev-1.13` | other | external | no | not a chat model (other) |
| `x-ai/grok-4.6` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `x-ai/grok-4.7` | chat, reads images | external | no | closed model reached through a proxy: its weights run outside any enclave r0 can check |
| `z-ai/glm-5.3` | chat | tinfoil | no | no attestation report (provider returned 503) |
| `z-ai/glm-5.3-flash` | chat, reads images | vllm | yes | attestation verified (full check) |
