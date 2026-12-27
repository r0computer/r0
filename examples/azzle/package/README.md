# @r0computer/azzle

Checks an Azzle delivery made with an r0 enclave proof, with one command (Node 22 or later):

```sh
npx -y @r0computer/azzle verify https://github.com/r0computer/r0/tree/main/examples/azzle/deliveries/nano-37 --task-id v2:nano:37
```

The delivery can be a folder or an https link to one (a GitHub folder link works). With `--task-id` the check reads
from Base itself (chain 8453, through `--rpc URL` if given, then `https://mainnet.base.org`, then `https://base-rpc.publicnode.com`) the task text and the workHash the
receipt's worker submitted (when an RPC fails, a `note:` line on stderr names it before the next one is asked), then:

1. the submitted workHash is the hash of `receipt.json` (keccak256 of its JSON with keys sorted, `receiptHash` left out);
2. the receipt lists the SHA-256 of `work.md` and of `proof.json`, and both files have those hashes;
3. the proof's hardware evidence is replayed offline up to the Intel and NVIDIA roots; the enclave key comes from that
   evidence only, and it signed the encrypted request and reply in the proof;
4. the opened request is exactly the posted task with this task id and worker, and the reply is exactly `work.md`.

It ends with `VALID`, `NOT VALID` or `COULD NOT CHECK` and one plain reason. `NOT VALID` means the delivery fails a
check. `COULD NOT CHECK` means the network, every RPC or a download failed, so nothing was decided about the delivery.
Exit code 0 for valid, 1 for not valid, 2 when something is missing (if the task text is not on Base, it says so and
asks for `--task FILE`, the task exactly as posted), 3 for could not check.

Without `--task-id` it runs offline: `verify DIR --task FILE [--hash 0x...]`.

What a valid result does not show: that the work is right or good, or that it was the only answer the worker asked for
(a worker may ask several times and hand in the answer it likes best).

The contract addresses come from Azzle's deployment manifest (`contracts/deployments/base-8453-nano.json` in
github.com/azzle-lab/azzle), loaded at run time. Every check, and which ones are fatal:
https://github.com/r0computer/r0/tree/main/examples/azzle

Licence: Apache-2.0. The licences of the bundled third-party code are in `bin/r0-azzle.mjs.LICENSES.txt`.
