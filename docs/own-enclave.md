# r0's own enclave: plan and cost estimate

Status: **soon**. Nothing is rented. The code, the deployment files and the verifier exist and are
tested locally in a labelled simulation mode and against a real recorded Intel TDX quote. No user
traffic goes to an r0-run enclave today.

Prices were collected on 2026-12-19. They change often, so check them again before renting.

## Why

Today every answer comes from a third-party provider's enclave (NEAR AI Cloud; Tinfoil is next).
r0 verifies those enclaves but cannot choose their code. If r0 runs one small open model in its own
TEE, r0 controls the full stack: the image, the model weights and the measured compose file. Every
byte of that stack is pinned by hash, and the browser checks it before it sends anything.

## What runs

`infra/own-enclave/docker-compose.yml` runs inside one Intel TDX confidential VM. It is booted by a
TDX guest OS that measures the compose file into RTMR3 (the r0 fork of an Apache-2.0 TDX
container OS, `r0-dstack`; it must be forked before first use).

| Service | What it does |
|---|---|
| `model` | An OpenAI-compatible server for GGUF models (`r0-llama.cpp`, MIT; must be forked first). It listens on 127.0.0.1 only. |
| `fetch-model` | Downloads Qwen3-4B Q4_K_M (Apache-2.0 weights) once. It refuses the file unless its SHA-256 matches the pinned hash. |
| `enclave` | `packages/enclave` (`r0-enclave`). It serves `/attestation` and the sealed `/v1/chat/completions`. |

How the `enclave` service works:

- **Key.** At start it makes an X-Wing (X25519 + ML-KEM-768) key in memory. The key never leaves the VM.
- **Quote.** For each `/attestation?nonce=` it asks the CPU for a TDX quote through configfs-tsm. The quote's report data is:
  `SHA-512("r0-own-enclave-v1" || nonce || SHA-256(ehbpKey) || composeHash)`.
- **Requests.** Request bodies are sealed to that key with the same EHBP framing the app already uses for Tinfoil. Responses are sealed back per chunk.
- **Refusals.** It refuses to start without TDX unless `R0_ENCLAVE_SIMULATED=1` is set. In that mode every attestation says `tee: simulated`, and the browser shows "Simulated enclave: not private" and never treats it as verified.

## How the browser verifies it

`packages/attest/src/ownEnclave.ts` (`verifyOwnEnclave`). It runs these checks, in order:

1. **report**: the document is well-formed and answers this nonce.
2. **pq**: the key is the X-Wing KEM (post-quantum hybrid).
3. **intel**: the quote chains to Intel's root (DCAP). Collateral comes through the relay, as it does today.
4. **debug**: the TD is not in debug mode.
5. **binding**: the report data equals the formula above, so the key and compose hash are this VM's.
6. **eventlog + compose**: replaying the event log gives RTMR3. The compose hash measured there must equal the claimed one and be on r0's published list. Without an event log this is a warning, never a pass.
7. **measurement**: MRTD and RTMR0-2 match the published OS image values, once they are published.

Tests: `packages/enclave/test/enclave.test.ts` covers the sealed round trip, the refusals, the
simulation labelling, a real NEAR TDX quote (Intel chain passes, binding fails as expected) and the
event-log replay against a real dstack-style log.

## Release steps (when renting is approved)

1. Fork the model server and the TDX guest OS into `~/work/forks/r0-<name>` and log them in `LIST.md`.
2. Build the images locally. `scripts/pin.sh` writes their digests and the model SHA-256 into the files. Every `PIN-ME` placeholder makes a deploy fail on purpose.
3. `scripts/measure.sh` prints the compose hash. Publish it, and the OS measurements, in the app config and the docs.
4. Rent the VM (see costs below), deploy, then check `/attestation` with `r0 verify-enclave` and the app.
5. Add it as a provider in the gateway and the app, behind the same "verify before send" rule.

For local development, `scripts/simulate.sh` runs the service on 127.0.0.1 in simulation mode.

## Cost estimate (2026-12-19, USD, Linux; a month is 730 h)

### Option A: CPU confidential VM (recommended first step)

A 4B model at 4-bit fits in about 3 GB. On 8-16 vCPU it gives one or two slow streams. That is
enough to prove the full chain and to serve a "fully r0-run" model as an option.

| Instance | TEE | vCPU / RAM | $/h | $/month |
|---|---|---|---|---|
| Azure DC8es_v5 | TDX | 8 / 32 | 0.384 | 280 |
| Azure EC8es_v5 | TDX | 8 / 64 | 0.504 | 368 |
| Azure DC16es_v5 | TDX | 16 / 64 | 0.768 | 561 |
| GCP c3-standard-8 + TDX (est) | TDX | 8 / 32 | 0.445 | 325 |
| Phala tdx.large | TDX | 4 / 8 | 0.232 | 169 (too small for good speed) |

We found no published figure for a 4-bit 7B model on 8-16 Xeon vCPU with TDX on. This must be
benchmarked on the first rented hour before committing to a size.

### Option B: confidential GPU (later, if demand justifies it)

| Instance | TEE | GPU | $/h | $/month |
|---|---|---|---|---|
| Phala GPU TEE (US) | TDX + GPU CC | 1x H200 | 5.50 on-demand (24 h minimum); 4.40 with a 180-day commit | 4,015; 3,212 |
| Azure NCC40ads_H100_v5 (eastus2) | SEV-SNP + GPU CC | 1x H100 | 6.98 on-demand; 3.839 with a 3-year reservation | 5,095; 2,803 |
| GCP a3-highgpu-1g confidential (est) | TDX + GPU CC | 1x H100 | about 7.03, spot only (no on-demand) | about 5,130 (not 24/7) |

We found no confidential GPU instance on AWS.

The Azure option uses AMD SEV-SNP, not TDX, so it would need a second verifier path (an SNP
report and NVIDIA GPU attestation). The code today verifies TDX only.

### Option C: Google Confidential Space (looked at 2026-12-20; not chosen)

Confidential Space runs one container in a confidential VM (Intel TDX or AMD SEV, with NVIDIA H100 in
confidential mode generally available; Confidential G4 VMs with RTX PRO 6000 Blackwell GPUs are in
preview on AMD SEV). Google's own OS image starts the container and measures it.

What a verifier gets, from Google's documentation:

- **A signed token, not a raw quote.** The workload gets an OpenID-style token signed by Google Cloud
  Attestation (or by Intel Trust Authority, for TDX only). It names the container image digest,
  production or debug image (`dbgstat`), the OS image version and support state, the hardware model,
  the TDX TCB status and, for GPUs, whether confidential mode is on. The documentation does not say
  that a remote verifier can get the raw TDX quote or SEV-SNP report, and the token carries no MRTD or
  RTMR values.
- **Trust moves to the attestation service.** r0's browser today checks raw hardware quotes against
  Intel's, AMD's and NVIDIA's roots itself. With Confidential Space it would check a Google (or Intel
  Trust Authority) signature instead and trust that service to have checked the hardware. That is a
  weaker statement than r0 makes for its other providers, and the checks panel would have to say so.
- **The guest OS is Google's.** r0 could pin the container digest but not rebuild the OS image. OS
  images are supported for about one (LATEST) or six (STABLE) months, so the pinned values change on
  Google's schedule.
- **Binding.** Google's open-source prompt encryption client (Apache-2.0, Python, a C extension)
  binds the prompt to the attestation through attested TLS: the client compares the TLS channel's
  exported keying material with the value in the quote. A browser cannot read that value for its own
  TLS connection, and r0's messages travel through the relay as Oblivious HTTP, so the TLS session
  does not reach the enclave anyway. r0 would keep its own binding (an X-Wing key and nonce hashed into
  the token's nonce claim, sealed bodies as today).

Cost: the CPU option equals Option A's GCP row (C3 with TDX); Google gives no separate price for
Confidential Space. Confidential GPU prices: see Option B (H100; the GCP row there is spot only, not 24/7); G4 Blackwell: no price published for
the preview.

What r0's verifier would need: a token check (issuer, signature chain to the published root, expiry,
audience, nonce), the claims above with fixed expected values, and a "verified by the cloud's
attestation service, not by your browser" label. If Google documents raw-quote access for Confidential
Space, checks 3-5 above (Intel chain, debug, binding) could apply to it; checks 6-7 measure r0's own OS and would not.

Why not chosen: Option A (and the TDX rows of Option B) let the browser check the hardware quote and an
OS r0 builds; Option C does not. It stays the fallback if renting a TDX VM with r0's own OS proves impractical.

### Speed cost of confidential mode on GPUs (published measurements)

| Source | Setup | Throughput loss |
|---|---|---|
| arXiv 2409.03992 (2024) | H100 with SEV-SNP, 8B model | 3-7% |
| same | H200 with TDX, 8B model | 7.5-9% |
| arXiv 2607.19353 (2026) | H100 with TDX, 7B and 30B-A3B models | 17-21%; time to first token +22-28% |
| Vendor blog (Nov 2026) | H100 confidential vs non-confidential, after an inference-server fix | -1% to +2.4% (different server versions on each side) |

Before that fix, confidential mode ran at about 1/10 of the speed. Pin a fixed server version and
benchmark it.

### Bottom line

- **A CPU TDX VM costs about $280-370 a month.** It needs no long commitment and is enough to ship "r0's own enclave" for one small model.
- **One confidential GPU running 24/7 costs about $3,200-5,100 a month.** The low end needs a 180-day or multi-year commitment.
- **Google Confidential Space (Option C)** needs no OS of r0's own, but the browser would trust Google's attestation service instead of checking the hardware quote itself; kept as a fallback.

The decision to rent is a human decision. It is listed in `~/work/REPORT.md`.

## Licences of the stack

Every part we would use is MIT or Apache-2.0: the model server, the TDX guest OS, the GPU
attestation tools and the Qwen3 weights. Two stacks we looked at are excluded because of their
licences:

- one TDX host setup is GPL-3.0;
- two confidential Kubernetes stacks are BUSL-1.1.
