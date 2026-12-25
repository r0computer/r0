# Delivery for Azzle Nano bounty v2:nano:37

This folder holds r0's delivery for the Azzle Nano bounty task `v2:nano:37`, exactly as it was handed in. The four
files are byte for byte the ones whose hashes were submitted; `.gitattributes` in the folder above keeps Git from
changing their line endings.

- `task.md`: the task as posted ("Explain Azzle Nano in 100 words"), byte for byte.
- `work.md`: the delivered text, exactly as the model wrote it.
- `proof.json`: the enclave proof (hardware evidence, the encrypted request and reply, the enclave's signature, the
  opening). The format is described in [../../README.md](../../README.md).
- `receipt.json`: the `azzle-receipt-v2` that lists the SHA-256 of `work.md` and `proof.json`. Its `receiptHash`,
  `0xe3a0506b78aacafdb26a42d52bea4bdec59ab4f6354d7bc9f333dc4bf690ae5d`, is the `workHash` that was submitted.

Submit transaction on Base (chain 8453):
[`0x30de85e27bff784dc068a1a271f0eee67ce9b9634b9faf2fa75043e5cfe5c01a`](https://basescan.org/tx/0x30de85e27bff784dc068a1a271f0eee67ce9b9634b9faf2fa75043e5cfe5c01a),
sent by the worker `0x50838bce3e2d75b1226330b7107105be9a6aedb2`; its calldata carries the `receiptHash` above.

Model: `deepseek-ai/DeepSeek-V4.1-Flash-1017` served by NEAR AI in an Intel TDX enclave with 8 NVIDIA GPUs. The model
name is measured: the served weights are named in the compose file whose SHA-256 the enclave signed in its deploy log.
The evidence was captured on 2026-12-25 at 10:30:06 UTC.

## Check it

From a fresh clone of this repository, at its root (Node 22 or later). `npm ci` and the build need the network once;
the check itself runs offline:

```sh
npm ci && sh examples/azzle/build.sh && node examples/azzle/dist/r0-azzle.mjs verify examples/azzle/deliveries/nano-37 --task examples/azzle/deliveries/nano-37/task.md --hash 0xe3a0506b78aacafdb26a42d52bea4bdec59ab4f6354d7bc9f333dc4bf690ae5d --require-measured-model
```

It ends with `VALID` and the receipt hash. Every check it runs, and which ones are fatal, is listed in
[../../README.md](../../README.md).

## What it does not show

- The quality of the text, or whether it meets the task's word count and wording rules: read `work.md` for that.
- Whether the poster or a juror accepted the delivery, or whether anything was paid: that is decided on Azzle, not here.
- When the work was done: the time inside the request is written by the worker; the hardware evidence is judged as at
  its own capture time.
- That this was the only answer asked for: a worker may ask several times and hand in the one it likes best.
- Physical attacks on the hardware, or flaws in Intel's or NVIDIA's chips not yet covered by their published fixes.
  The GPU driver (595.58.03) predates the fix in NVIDIA bulletin 5950; the verifier reports this as information,
  because the bulletin only counts as a warning from 2027-01-15, after this evidence was captured.
- Anything secret: the opening in `proof.json` lets anyone read this one request and reply, by design.
