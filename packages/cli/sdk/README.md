# @r0computer/sdk

Call open models that run in verified hardware. The client looks like the OpenAI client; the difference is what happens
before a request leaves your process. It checks the enclave's hardware report and r0's public key log, encrypts the
conversation to that enclave, and only then sends it. The answer comes back with a signed receipt.

Payment: test USDC on Base Sepolia (no value) by default; with `network: 'base'`, real USDC on Base mainnet (sold since
2026-12-26).

## Install

```sh
npm install @r0computer/sdk
```

Requirements: Node.js 22 or newer, or a current browser. On an older Node.js the client stops at once with one plain error (code `node_too_old`), and nothing is sent. No dependencies: everything is in one file per platform.

## Quick start

```js
import { R0 } from '@r0computer/sdk';

const r0 = new R0({ free: true });               // a few requests a day, no wallet
const res = await r0.chat.completions.create({
  messages: [{ role: 'user', content: 'What is a Merkle tree?' }],
});
console.log(res.choices[0].message.content);
console.log(res.r0.verification.state, res.r0.receipt?.receiptHash);
```

Streaming works as usual; the last chunk holds the receipt:

```js
const messages = [{ role: 'user', content: 'Count to five.' }];
for await (const chunk of await r0.chat.completions.create({ messages, stream: true }))
  process.stdout.write(chunk.choices[0].delta.content ?? '');
```

Errors are `R0Error`s with a `type`, an HTTP-like `status` and, where r0 knows more, a `code`:

```js
import { R0Error } from '@r0computer/sdk';

try {
  await r0.chat.completions.create({ messages: [] });
} catch (e) {
  if (!(e instanceof R0Error)) throw e;
  console.log(e.type, e.code ?? '-', e.message);   // invalid_request_error - messages is empty: give at least one, such as [{ "role": "user", "content": "Hello" }]
}
```

TypeScript: types come with the package. In strict mode check `res.r0.receipt` before use: Shielded answers and
messages with pictures have none. A CommonJS program (`require`) needs Node.js 22.12 or newer.

Every `js` sample above runs as printed (a test runs them against r0's gateway code with a simulated enclave). The
paid-job lines below need a funded test wallet and are fragments.

## Paying

Give exactly one of these:

- `privateKey`: a Base Sepolia **test** wallet key. It signs a USDC authorization for a pack of credits when they run
  out, in your process, and nothing else.
- `wallet`: `{ address, signTypedData }`, for a wallet that signs itself. Use this in web pages.
- `free: true`: the public free tier, for programs only. It does not work in web pages.
- `credits`: spend existing credits and never buy, so this machine needs no wallet key: a list of credits (each is taken
  in once), or `true` for the ones already saved.
- `tokens`: your own source of credits.

Real USDC on Base mainnet (sold since 2026-12-26: 0.10 for 100 credits, also 0.50 and 1.00; the wallet needs no ETH):
add `network: 'base'` to `privateKey` or `wallet`. The SDK checks r0's mainnet credit key against the
public key log, pays only the token, amount and payee written in its code, and keeps those credits apart in the credits
file; they are spent only by a client with the same setting. `rpcBase` names your own Base node.

Unspent credits are kept in `~/.r0/sdk-credits.json` (Node.js), or where `creditsStore: { load, save }` puts them.
Whoever can read them can spend them.
One file can hold credits from several r0 servers (app.r0.computer, a local demo, your own gateway): each
credit names the key that signed it, and a server is sent only its own. A credit a server still refuses is moved to
`refused` in the file and not sent again.
A credit the server says was used before (a copy of the file, or a list given twice) is set aside, nothing reaches the
model, and the request goes again with the next credits, at most twice; the others sent with it come back if unused.

## Paid jobs (x402)

With `privateKey` or `wallet`, `r0.paid` buys one item from r0's x402 shelf with test USDC on Base Sepolia, or with
`network: 'base'` real USDC on Base at the same prices:

```js
const check = await r0.paid.check('Qwen/Qwen3.6-35B-A3B-FP8'); // 0.01: a machine check of the enclave, verified here
const stamp = await r0.paid.notary('0x' + sha256hex);         // 0.01: a timestamp for one hash made on your side
const report = await r0.paid.report('0x...');                 // 0.05: a report on a Base address, receipt checked here
```

Before signing, the SDK checks the price, token, network and r0's address against values in its code. r0 settles the
payment only for a finished result; if the answer is lost, the same signed payment is sent again and returns the same
result. `payment.tx` is the settlement transaction. With `network: 'base'` the same calls pay real USDC on Base (limits:
10 USD per payment and per wallet a day, 100 USD a day for everyone). Only r0's mainnet payee, written in the SDK's code,
can be paid from r0's own hosts.

## API

- `r0.chat.completions.create({ model?, messages, max_tokens?, stream? }, { signal? })`, and `temperature`, `top_p`,
  `presence_penalty`, `frequency_penalty`, `seed`, `stop`, `tools`, `tool_choice`, `parallel_tool_calls` and
  `response_format`. Tool calls and JSON answers are new and not yet tried with every live model. `logprobs` is an
  error, not ignored.
- `await r0.credits.left()`: credits on hand now, read from the credits file (nothing is sent); `null` with `free: true`.
- `r0.models.list()`: the models r0 lists now, with their price in credits.
- `r0.models.verify(id)`: a fresh check of that model's enclave. Sends no text and costs nothing.
- `r0.receipts.verify(receipt)` (the object, or a receipt file's text): signatures, conversation and the record on Base (receipts anchored until 2026-12-21: Base Sepolia).
- `r0.receipts.verifyShare(linkOrFileText)`: a shared answer (app.r0.computer/#/s/ link or shared file), checked as the share page does; `opened` holds the text only if it passed, `fromEnclave` when the enclave's signed reply opened to it.
- `r0.receipts.verifyShieldedRecord(fileText, { question, answer })` (soon: the sealed Shielded path is not running yet): a Shielded record, signed by r0's forwarder enclave. Checks its signature, its build in r0's key log and its hash on Base; with the exact messages sent (placeholders included) and the answer, both hashes. It says this text went to the provider and this answer came back, unchanged, at this time. It does not prove which model wrote the answer, and the provider read the text.
- `R0Error` with `type`: `r0_verification_failed` (a check failed, **nothing was sent**), `invalid_request_error` or
  `r0_error`; and `code` where r0 knows more: `insufficient_credits` (status 402: no credits left and none can be
  bought), `free_credits_used_up` (429: the free tier is used up for today; pass `code` or credits instead of `free: true`)
  or `model_not_found` (404). A call you stop with `{ signal }` (an AbortController or `AbortSignal.timeout(ms)`)
  throws `name` `AbortError`, `type` `aborted`, `code` `aborted` or `timeout`, also in the middle of a stream: do not retry it as an r0 failure.

Full guide: https://docs.r0.computer/build.html

## Security notes

- Receipts hold the conversation. Keep them private.
- r0 runs both its relay and its gateway today. Neither can read the conversation, but you trust r0 not to combine what
  they record about your address and your use. `relayUrl` sends through someone else's relay.
- In a web page, visitors trust the page: it sees the conversation and holds the credits.
- The SHA-256 of `node.mjs` and `browser.mjs` is in r0's public key log. To check an installed copy, choose the file at
  https://app.r0.computer/#/verify, or run `node r0.mjs verify-download <file>` with the command line from docs.r0.computer.

## Licence

Apache-2.0 (see LICENSE). Bundled third-party code keeps its own licences: see THIRD-PARTY-LICENSES.txt.
