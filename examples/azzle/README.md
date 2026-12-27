# Azzle delivery with an enclave proof

A worker hands in work for an Azzle task together with a proof that the work is the unchanged answer of an open model
running in attested hardware (models served by NEAR AI; the sample ran in an Intel TDX enclave with NVIDIA GPUs) to exactly the posted task.
Anyone can check the proof offline. The check does not rely on r0's signature: the enclave key comes from the
hardware evidence, checked up to the Intel and NVIDIA root certificates built into r0's verifier. Both the CPU and
the GPU check must pass: a warning on either makes the delivery not valid.

## What is in a delivery

A folder with three files:

- `work.md`: the delivered work, exactly as the model wrote it.
- `proof.json` (`r0-azzle-proof` v1):
  - the attestation evidence of the check made right before sending: the provider's report, Intel's collateral and NVIDIA's signed GPU result;
  - the exact encrypted request bytes and the exact encrypted reply bytes;
  - the enclave's ed25519 signature over `model:sha256(request):sha256(reply)`;
  - the opening: the request's one-time X25519 secret and the client public key;
  - the deployed compose files that name the served model weights;
  - r0's receipt for the answer, without content and salt.
- `receipt.json`: an `azzle-receipt-v2` with two artifacts, the SHA-256 of `work.md` and of `proof.json`.

`receiptHash` is keccak256 of the receipt's JSON without `receiptHash`, with keys sorted at every level (arrays keep
their order, no spaces). This is the `workHash` a worker submits on an Azzle Nano bounty, and the value to pass as
`--hash` when verifying.

The worker sends the task alone: one user message, no system message, no cache tag, no tools, no sampling settings.
The message starts with two lines, `Azzle task <task id>` and `Worker <address>`, then an empty line, then the task
exactly as posted. A proof therefore cannot be reused for another task or another worker.

## What the verifier checks

1. The receipt hash, the submitted hash (`--hash`), and that the receipt lists the hashes of the work and the proof.
2. The proof names the same task and worker.
3. The evidence is NEAR hardware evidence (mock or other formats are refused). It is checked again offline, as at the
   time it was captured: Intel's signature on the quote and its TCB status, NVIDIA's signed GPU result, and the key
   binding. The enclave key is taken from this evidence and nowhere else.
   Any check that fails stops here. Two checks must also pass outright, a warning is not enough (see the list below):
   `cpu` (Intel TDX quote with TCB status UpToDate, or AMD SEV-SNP report) and `gpu` (NVIDIA's signed result for this
   request's nonce is in the proof and checks out, with no warning, and the report lists at least one GPU and as many as
   NVIDIA's result covers).
4. That key signed `model:sha256(request):sha256(reply)`, with both hashes computed locally.
5. The one-time secret is the one inside the request, the request opens with it and the enclave key, it is in its one
   canonical JSON form (no duplicate keys or extra characters), and it holds exactly one user message: the posted task
   with this task id and worker. Allowed fields: `model`, `messages`, `stream`, `max_tokens`, `reasoning_effort`.
6. The reply opens with the same secret, is complete, ends with `stop`, and is exactly `work.md`.
7. Reported only: whether the model name is measured (the served weights are named in the compose file whose SHA-256
   the enclave signed in its deploy log) or only named by the operator; r0's receipt and whether it matches. Removing
   r0's receipt from the proof leaves the result unchanged. `--require-measured-model` refuses a proof whose model name
   is not measured.

### Every check of the hardware replay: fatal or reported

Fatal means NOT VALID, with that check's reason as the one line the verifier prints.

| Check | Fatal | Reported only |
|---|---|---|
| `report` (the provider's report names this model) | fail | |
| `intel` (TDX quote signed by Intel) | fail; warn (TCB not UpToDate, or a collateral problem) | |
| `amd` (SEV-SNP report signed through AMD's key service) | fail | |
| `debug`, `fresh` (our nonce), `binding` (enclave key in the signed quote), `eventlog`, `compose`, `mrtd`, `quote` | fail | |
| `gpu-nonce` (GPU evidence made for our nonce) | fail or warn; missing `nvidia_payload` | |
| `gpu` (NVIDIA's signed result) | fail; warn of any kind: no `evidence.nras` in the proof, a result that does not check out (unreadable, wrong key, expired at capture time), a certificate NVIDIA put on hold, a GPU driver without the fix of an NVIDIA security bulletin; zero GPUs; fewer or more GPUs in the report than in NVIDIA's result | |
| `engine` (inference software not on r0's list of known-vulnerable builds) | fail | skip (engine not named) |
| `ohttp-key` (the enclave's OHTTP key) | fail | warn (no OHTTP key in the report: the delivery does not use it) |
| `code` (signed deploy log) | fail | warn (not provided, or not checkable on AMD yet): the model name then cannot be measured |
| `weights` (served weights named in measured configuration) | only with `--require-measured-model` | skip (named by the operator), warn (served as an adapter) |
| `engine-advisory` (engine version against published advisories) | | warn, skip |
| `containers` (other containers next to the model) | | warn, skip |
| `operator`, `registry` | | skip |

NVIDIA firmware and driver warnings are fatal on purpose. A delivery claims that the work came from a confidential GPU
machine, and the person paying cannot ask again later: a GPU whose certificate NVIDIA put on hold, or whose driver
misses a published security fix, does not back that claim. The evidence is judged as at its capture time, so a
delivery that was valid stays valid; a bulletin that takes effect later only refuses deliveries captured after its
date (for example NVIDIA bulletin 5950 from 2027-01-15). The worker then stops before sending and says to try another
model. The same holds for an Intel TCB that is not up to date.

Reported warnings are printed as `info` lines and named in the adapter's `notes`; they never make a delivery valid or
not valid.

As an Azzle off-chain `VerifierAdapter`: `r0EnclaveVerifier` in `src/verify.ts` (domain `ai.tee-inference`,
`evaluate(receipt, { task, files: { work, proof }, hash? })`, confidence 1 or 0, `evidenceHash` = SHA-256 of the proof).

## What it does not show

- The quality of the work. It shows where the text came from, not whether it is good. A worker may also ask several
  times and hand in the answer it likes best.
- Physical attacks on the hardware, or flaws in Intel's or NVIDIA's chips not yet covered by their published fixes.
- When the work was done. The time inside the request is written by the worker, and the evidence is judged as at its
  own capture time, which the worker chose. r0's receipt carries r0's signed time, but this check does not rely on it.
- Secrecy of this one exchange: the opening lets anyone who has the proof read this request and this reply (and
  nothing else). Only hand in tasks whose text and answer may be read by whoever receives the proof.

## Check a delivery with one command

With Node 22 or later, without this repository:

```sh
npx -y @r0computer/azzle verify https://github.com/r0computer/r0/tree/main/examples/azzle/deliveries/nano-37 --task-id v2:nano:37
```

The delivery can be a folder or an https link to one. With `--task-id` the check reads from Base (chain 8453,
`--rpc URL` if given, then `https://mainnet.base.org`, then `https://base-rpc.publicnode.com`) the posted task text and the workHash that the receipt's worker submitted,
(when an RPC fails, a `note:` line on stderr names it before the next one is asked) and prints the chain from Base to the files
before the checks below:

```
workHash       0xe3a0…ae5d on Base (submission 0 to 0x9126…373f, by 0x5083…edb2)
receiptHash    0xe3a0…ae5d = keccak256 of receipt.json (keys sorted, receiptHash left out): the same as the workHash
receipt lists  work.md    sha256 0x084e3436…330630; the file is 0x084e3436…330630: the same
receipt lists  proof.json sha256 0x5695cfc9…ecb1d6; the file is 0x5695cfc9…ecb1d6: the same
```

So the submitted workHash is the hash of the receipt, and the receipt covers the work and the proof. The last line is
`VALID`, `NOT VALID` or `COULD NOT CHECK` with one plain reason; the exit code is 0, 1, 2 when something is missing,
or 3 when the network, every RPC or a download failed (nothing was decided about the delivery). If the task text
is not on Base, it says so and asks for `--task FILE`; a `--task` file that differs from the text on Base is NOT VALID.
The package's source is `src/` here, built with `build.sh` into `package/`.

## Run it

From a clean copy of this repository (Node 22 or later):

```sh
npm ci
sh examples/azzle/build.sh
node examples/azzle/dist/r0-azzle.mjs verify examples/azzle/sample/delivery \
  --task examples/azzle/sample/task.md \
  --hash 0xa26bc47e54691ae3270502a1a6edfe80ef1bd496076c2cec1b6659bd809c5dd2 \
  --require-measured-model
```

The sample delivery was made live on 2026-12-24 with Qwen 3.6 35B for a placeholder task id and worker
(`v2:nano:0`, `0x…dEaD`). Verifying it needs no network.

A real delivery, handed in for the Azzle Nano bounty `v2:nano:37` on Base, is in
[deliveries/nano-37](deliveries/nano-37/README.md) with its own one-line check.

To deliver a task yourself (this sends one request through r0's relay and uses r0's daily free credits):

```sh
node examples/azzle/dist/r0-azzle.mjs deliver --task-id v2:nano:12 --worker 0xYourAddress \
  --task task.md --out delivery
```

`task.md` must hold the task exactly as posted, byte for byte; the verifier compares it exactly.

The worker checks the evidence against the hardware rules above before it sends anything, and stops (nothing sent,
no credits used) if a delivery could not be valid. After the answer arrives it runs its own verifier on the finished
delivery; one that does not pass is written to `delivery.not-valid` for you to read and is not handed in.

## Azzle Nano bounty: prepare a submit (never sent)

```sh
node examples/azzle/dist/r0-azzle.mjs nano-open
node examples/azzle/dist/r0-azzle.mjs nano-prepare --task-id v2:nano:N --worker 0xYourAddress --out nano-N
```

`nano-open` lists Bounty tasks on Base that still take submissions. `nano-prepare` loads Azzle's Nano deployment
manifest at run time, reads the task and its public scope, writes the scope to `nano-N/task.md` (the posted task, byte
for byte), does the work into `nano-N/delivery`, and writes `nano-N/unsigned.json`: the unsigned transactions (an
approval of exactly the bond, then `submit(taskId, receiptHash)` on the Bounty contract) with the exact USDC and an ETH
estimate the worker wallet needs, and what it is short of. It only reads from the chain: it loads no key and signs or
sends nothing. `--delivery DIR` uses a delivery made earlier; `--plan-only` shows the transactions and amounts with a
zero placeholder hash, without doing the work. With `--delivery` the delivery is verified against the posted scope first,
and nothing is prepared if it does not pass. Sign and send only after checking the delivery with `verify`.

Only some tasks fit: the work must be text a model can write from the scope alone. A task that needs access to a
repository, a running site or a workspace cannot be done this way, and its poster may expect a different `workHash`.

Tests: `npx vitest run examples/azzle` (one byte changed in the work, the proof, the receipt, the task, the worker or the workHash on Base; task text not on Base; honest delivery, work changed, task changed, other task id, other worker,
extra system message, extra fields, duplicate keys, own key instead of the enclave's, changed quote, mock evidence,
wrong opening, receipt removed; GPU: NVIDIA result removed, unreadable or expired, GPU evidence for another nonce or
none, zero GPUs, a GPU count that differs from NVIDIA's, any GPU or CPU warning, the worker's own check; Nano:
exact-bond approval and calldata).

## Changes

- 2026-12-26 (0.1.2): a failed network, RPC or download prints COULD NOT CHECK (exit 3), not NOT VALID; a second public
  RPC is tried first. NOT VALID is kept for a delivery that fails a check (or a task Base says does not exist).
- 2026-12-26: `verify` takes a folder or an https link and `--task-id`: it reads the task text and the submitted
  workHash from Base and ends with VALID or NOT VALID and one reason. Published as `@r0computer/azzle`. Asked for by
  Azzle.
- 2026-12-25: missing or broken NVIDIA evidence makes a delivery NOT VALID (before, it was only a warning and the
  result stayed VALID). Reported by Azzle. The table above lists every check; the worker refuses to hand in a delivery
  its own verifier does not accept.
