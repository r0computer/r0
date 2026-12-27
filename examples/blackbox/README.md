# blackbox: a flight recorder for AI agents

Which model answered, when, what it was told and what it said, with an r0 receipt for each answer. One file,
Node 22, nothing to install: https://docs.r0.computer/downloads/blackbox.mjs (and `blackbox.mjs.sha256`).

    node blackbox.mjs start      # the r0 endpoint on http://127.0.0.1:8790/v1 (OpenAI-compatible), public free tier
    node blackbox.mjs list       # time, model, asked, answered, on Base yes or not yet
    node blackbox.mjs show N     # one answer in full, with its proof.r0.computer link (hashes only)
    node blackbox.mjs check      # verify every receipt: r0's signatures, the text against its hash, the batch on Base

Give any agent the address and the key in `~/.r0/local-key` as its own model endpoint. The readable text stays in
`~/.r0/receipts.jsonl` on this computer. A receipt proves which enclave model answered and that the text was not
changed afterwards; it does not prove the answer is right, and an agent may have asked more than once. Answers to
images have no receipt yet.

Build it from this repository (after `npm ci`): `sh examples/blackbox/build.sh` gives `examples/blackbox/dist/blackbox.mjs`.
