# r0 code demo

`cart/` is a tiny project with one real bug and one failing test: a 20% discount code takes 20 off instead of 20%.
`npm test` (or `node --test test/cart-check.mjs`) shows 2 passing tests and 1 failing one.

## Recordings

Real sessions, recorded as asciicast v2 (100 columns x 28 rows) with `record.py` (Python standard library only).
Nothing was edited, cut or invented. Play them with any asciicast player, for example `asciinema play take1.cast`.

| Take | Prompts typed | Model | Requests / credits | Run time |
| --- | --- | --- | --- | --- |
| `take1.cast` | "the total is wrong, find out why", then "fix it and run the test" | Qwen/Qwen3.6-35B-A3B-FP8 (NEAR AI enclave) | 8 / 8 | 26.4 s |
| `take2.cast` | "the total is wrong, find out why" | Qwen/Qwen3.6-35B-A3B-FP8 (NEAR AI enclave) | 6 / 6 | 21.4 s |

Both were recorded on 2026-12-24 at 02:14 and 02:15 UTC, on Linux with Node.js 22. Each take used a fresh copy of
`cart/` and the published package (`npx -y @r0computer/code@0.2.1`). The recorder:

- prints the first line (`$ npx @r0computer/code`) to show the command,
- types the prompts above,
- answers `y` at every `Allow? [y/N]`.

Everything else is r0 code's own output. In take 1 the model had already fixed the bug in its first answer, so the
second prompt only ran the test again.

The credits came from r0's operator test allowance, not from the free tier: the recording machine's address had
already used that day's free credits. 1 credit = 0.001 USDC.

A third take was not recorded. The live-request limit for this release was 25. The two takes and the earlier tests
on the same day used 24.

To record your own take (Linux or macOS):

```
cp -r cart ~/cart
PROMPTS='the total is wrong, find out why' python3 -I record.py take.cast ~/cart -- npx -y @r0computer/code
```
