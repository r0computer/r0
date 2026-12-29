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

## Handing work to another agent

    node blackbox.mjs pack WORK... --out DIR --from A --to B   # the agent that hands over
    node blackbox.mjs open DIR                                 # the agent that receives: exit 0 good, 1 changed or failed, 3 could not check
    node blackbox.mjs handoff-demo                             # both sides in one run, about a minute, 4 calls

`pack` copies the work files, the receipts of the calls they came from (`box.jsonl`) and `handoff.json` (SHA-256 of
every file, the receipt hashes in order, from, to, time, and the handoff it built on, so handoffs form a chain). One
last short call on r0 carries the SHA-256 of `handoff.json`; its receipt (`seal.json`) goes into r0's next batch on
Base. Work made on another model gets a paid timestamp instead (`--stamp --key-file FILE`), with no box. A pack holds
the conversation of those calls (`--text work`, the default; it says how many first and stops on anything that looks
like a key or a token); `--text none` keeps hashes only. `open` checks the files, every receipt and the fingerprint on
Base, and says for each file whether it is word for word in an answer, written by a tool call in an answer, unchanged
from the handoff it built on, or not in the box. It does not show that the work is right, that these were the only
calls, or what a tool did outside the model unless its result came back into a later call.

Build it from this repository (after `npm ci`): `sh examples/blackbox/build.sh` gives `examples/blackbox/dist/blackbox.mjs`.
