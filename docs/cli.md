---
slug: cli
title: Command line
nav: Command line
description: Check r0 receipts, model enclaves and the web app from your own computer with one file and Node.js.
---
# Command line

Everything the app checks in your browser, you can also check from a terminal: an answer receipt, a model's enclave
right now, the web app's files, and r0's attestation history. The same verification code runs as in the app; the
checks run on your computer, so you do not have to trust the r0 web page to do them.

Requirements: Node.js 22 or newer. One file, no dependencies: `r0.mjs` ([download](downloads/r0.mjs), [SHA-256](downloads/r0.mjs.sha256), [licences of the open-source code it includes](downloads/r0.mjs.LICENSES.txt)).

```
curl -O https://docs.r0.computer/downloads/r0.mjs
sha256sum r0.mjs
node r0.mjs help
```

Each download is listed by SHA-256, with the source commit it was built from (marked "with uncommitted changes"
when the build had changes not yet in that commit, which that commit alone does not rebuild), as a `download` entry in r0's
[public key log](verify-app.html#public-key-log); a file is copied to the download folder only after its entry is in
the log. Compare the hash `sha256sum` prints with those entries in a way that checks the log itself: the
[Verify a receipt](https://app.r0.computer/#/verify) page of the app (choose the file under "Check a downloaded r0
file"), or, once you have a copy you trust, the command line:

```
node r0.mjs verify-download --state head.json r0.mjs     (or r0-relay.mjs; exit 1 if the file is not in the log)
```

What this proves, and what not yet: the file is in the signed log r0 showed you, and with `--state` that log only
grew since you last looked. r0 serves both the log and the file, so until independent witnesses cosign the log
(soon), it could show one person a log with an extra entry. Comparing your head code (`node r0.mjs keylog`) with
someone else's, or your devices comparing heads through sync, catches that. The `.sha256` file next to each download
comes from the same server as the file and proves even less.

Rebuilding: every build bundles both downloads twice and stops if the bytes differ, and every deploy from a
committed tree rebuilds both downloads from that commit in a clean checkout and compares them with the log.
You can repeat that from the public source: see README.md, "Rebuild the downloads".

## Check a receipt

In the app, open an answer's **Receipt** and download it. Then:

```
node r0.mjs verify r0-receipt-1a2b3c4d.json
```

This checks:

- The receipt hash matches its contents.
- r0's signature: the signer must be the key r0 publishes in `/api/config`. If the config cannot be loaded, a valid
  signature is only a warning: it shows that some key signed the file, not that it was r0's.
- r0's post-quantum signature (ML-DSA-65), with the published key id. Missing on a receipt made since 2026-12-20, or on
  one whose answer time is not in the exact form r0 writes: fail.
- The enclave's own signature over the encrypted request and answer, when the provider gives one.
- Your conversation against the salted hash, when you downloaded the copy with the conversation.
- What the browser had checked before sending, and that the key log head it recorded is still part of r0's
  public key log today (newer receipts only).
- That the receipt hash is in a batch r0 anchored on Base (Base Sepolia until 2026-12-21): the CLI calls the anchor contract itself and
  prints the anchoring transaction on Basescan. A receipt from the last hour may still be queued (a warning).

The exit code is 1 if any check fails, so you can use it in scripts. Add `--json` for machine-readable output.

A full proof file (`r0-proof-….json`, from the receipt sheet) works the same way: `r0 verify` then also redoes the
attestation check from the evidence in the file, offline, and checks that the evidence is the check the receipt was
made from. A chat's audit file (`r0-audit-….json`, from the chat's menu) checks every answer of that chat the same
way and prints one line per answer.

## Check an enclave now

```
node r0.mjs verify-enclave --model Qwen/Qwen3.6-35B-A3B-FP8
node r0.mjs verify-enclave --provider tinfoil
node r0.mjs verify-enclave --model Qwen/Qwen3.6-35B-A3B-FP8 --direct
```

The model id may also come without `--model`: `node r0.mjs verify-enclave Qwen/Qwen3.6-35B-A3B-FP8`. `node r0.mjs models` lists the ids r0 offers now; models come and go as providers change them, and an id r0 does not list stops with the closest listed ids.

This asks for a fresh attestation with a random nonce made on your computer, then checks it on your computer:
the Intel TDX quote and its chain to Intel's root, debug mode off, the nonce, the encryption key bound into the
quote, the boot log, the deployed containers and the NVIDIA GPU evidence (for the second provider, the AMD SEV-SNP
report, the signed release and the post-quantum key). By default the request goes through r0's Oblivious HTTP relay,
like the app's. With `--direct`, the report comes straight from the provider and NVIDIA's attestation service, with
no r0 server involved. Intel's collateral comes through the relay by default and straight from a public collateral cache with `--direct`.

`node r0.mjs models` lists the models offered now.

With `--strict`, a warning counts as a failure too (exit code 1), the same rule as strict mode in the app. Use it in
scripts and monitors that must only accept a fully verified enclave, for example one whose hardware is below r0's
advisory floor (see Hardware advisories).

## Ask a question from the terminal

```
node r0.mjs chat "What is a TEE?"
node r0.mjs chat --model Qwen/Qwen3.6-35B-A3B-FP8 --receipt answer.json --state r0-head.json "Summarise RFC 9458 in two lines"
```

Before anything is sent, this runs the same checks as the app, on your computer: a fresh attestation of the model's
enclave with a random nonce, and r0's public key log. If a check fails, nothing is sent and the exit code is 1.
Then the question is encrypted on your computer to the key the enclave attested and sent through r0's Oblivious HTTP
relay, with the request padded to a size bucket. r0 sees neither the question nor the answer.

- Without `--model`, the cheapest model offered is used. Every model in the app works here, with its provider's own
  encryption to the enclave this computer just checked. `--direct` checks are not possible for Chutes models.
- `--receipt FILE` saves a signed receipt, with your question and the answer in it, readable only by you (mode 600).
  Check it later with `node r0.mjs verify FILE`.
- `--state FILE` remembers the key log head, so the next run checks that the log only grew.
- Each question uses one free credit, claimed with a blinded token, like the app. Credits are limited per day.
- The answer comes at a steady pace with padding, so the relay cannot see when words were written; `--no-pace` turns
  this off (less data).
- The question starts with a random tag (one short line the model sees), so the provider's shared prompt cache
  never matches another user's request; `--no-cache-salt` leaves it out.
- When the model reasons before answering, `--reasoning` prints its reasoning above the answer. Without it, r0 only
  says that it reasoned and how many words, and says so plainly when the model used its whole output on reasoning.
- `--json` prints the answer, the reasoning, the checks and the sizes the relay saw, for scripts.

A question written on the command line stays on your computer in plain text where r0's encryption cannot reach it:
your shell keeps it in its history file, and while the command runs, other programs and other users of the same
computer can see it in the process list. To keep it out of both, give `-` instead of the question and pass the
question on standard input (at most 1 MB):

```
node r0.mjs chat - < question.txt
node r0.mjs chat --receipt answer.json -
```

With the second form, type the question and end it with Ctrl-D (Ctrl-Z then Enter on Windows).

With `--strict`, any warning (the enclave's checks, the key log's, or a TLS certificate r0 did not log) stops the message before anything is sent, as
strict mode does in the app; the command says which check warned and exits 1.

## Serve your AI agents

`r0 serve --key-file wallet.key` (or `--free`) runs an OpenAI-compatible endpoint on 127.0.0.1 for your own agents: each call is checked and end-to-end encrypted on your machine, paid with x402 blind credits (this command pays with Base Sepolia test USDC; real USDC on Base is in the SDK with `network: 'base'` and in `r0 buy --network base`), and answered with a receipt. See [Agent API](agent-api.html).

`r0 mcp --free` (or `--key-file wallet.key`) runs the same as an MCP server on standard input and output, for Claude Desktop, Cursor and other MCP clients. See [MCP server](mcp.html).

## Check the web app

```
node r0.mjs verify-app
node r0.mjs verify-app --root <root hash from the build list>
```

This downloads the app's build manifest and every file it lists, hashes them, and checks that they add up to the
manifest's root hash. With `--root`, it also checks that the root is the one you expected (see
[Verify the app](verify-app.html) for the list of published builds).

## Check r0's key log

```
node r0.mjs keylog --state head.json
node r0.mjs keylog --state head.json --root <root hash of a web app build>
```

This fetches r0's public key log through the relay and checks:

- the head is signed by r0's receipt key;
- the entries add up to the signed root;
- every key r0's config hands out is in the log: the relay keys, the credit key and the receipt keys;
- with `--root`, that this web app build is in the log too.
- r0's standard checkpoint of the log (see below) is signed by the logged checkpoint key and has the same root.
- the TLS certificate your computer was given is one r0 logged (a warning otherwise; see [Check r0's TLS certificates](#check-r0-s-tls-certificates)).

With `--state`, it saves the head it accepted and, on the next run, checks that the log only grew. Exit code 1 means a check failed.

If r0 rejects the relay key while any command runs (it replaces its keys every day), the command loads the new configuration and repeats the request only after the new keys pass this same check. `r0 chat` checks the key log with the very configuration it then sends with.

It also prints your head code (`r0head1:...`). `node r0.mjs keylog --compare CODE` compares someone else's head code with your log: same log, an older or newer state of it (newer is checked with a consistency proof from r0), or a different log, which proves r0 signed two logs that cannot both be true. It exits with 1 unless the logs agree.

With `--witness NAME:KEY,...`, it also checks that these witnesses signed the same log in the last 48 hours. The
app has its own list of witnesses built in; that list is empty until an independent witness runs (soon).

## Check r0's TLS certificates

```
node r0.mjs certs --state head.json
node r0.mjs certs --from issuances.json
```

r0 logs every TLS certificate its address serves in its public key log (entry kind `tls-cert`: the certificate's SHA-256, its public key's SHA-256 and its expiry), within 10 minutes of the web server starting to serve it. `r0 certs` checks the key log (as `r0 keylog` does), then lists every certificate that Certificate Transparency logs hold for `app.r0.computer` (or `--domain NAME`), wildcard certificates that cover the name included, and marks each one:

- `ok`: r0 logged this certificate, or it is for a public key r0 logged (only r0 can use it);
- `old`: not logged, but expired, so no browser accepts it;
- `FAIL`: an unexpired certificate for this name that r0 did not log. Someone other than r0 may be able to pose as r0 to browsers. The command exits with 1.

There is no "too old to judge" pass: whoever issues a certificate chooses its start date, and every certificate that was valid when r0 began logging (2026-12-20) is logged. The command also exits with 1 when it cannot judge: r0 has logged no certificate, the CT answer holds none of r0's own certificates (an empty or wrong answer), or the answer is longer than 50 pages.

When r0 renews its certificate, the new one is in CT logs a little before the web server serves it, and only then can r0 log it. In that window `r0 certs` shows r0's own new certificate as `FAIL` (with a note when it was issued in the last two days). Run it again later; a certificate that stays `FAIL` is not r0's.

The list comes from Cert Spotter's open search API (no account; it sees that your computer asked about this name, and it limits how often you can ask). With `--from FILE` the command reads the same list from a file instead (the JSON of `https://api.certspotter.com/v1/issuances?domain=app.r0.computer&match_wildcards=true&expand=dns_names`, fetched any way you like). The command trusts that list to be complete; Cert Spotter is a third party that could leave a certificate out.

`r0 chat` and `r0 keylog` also read the certificate the API's host gives your computer and warn when it is not in the log, or when it could not be read at all (`--strict` then refuses to send). A certificate renewed in the last few minutes warns once; run again later. This check opens its own TLS connection to the same host; it shows what that connection got, not every connection. The web app cannot run it: a page cannot read the certificate it was loaded with.

## Check the relay keys

```
node r0.mjs keys
```

Prints the keys your messages are encrypted to on the way through the relay, with the time each one is valid from and
until. r0 replaces them every day and deletes the old one an hour later. The list comes in the standard binary format
for Oblivious HTTP key lists (an IETF draft), and the command checks that:

- the list parses by the draft's rules;
- it names the same keys as r0's configuration, byte for byte;
- the lifetimes agree with the readable ones in the configuration;
- every key is inside its lifetime now (5 minutes of clock difference allowed);
- no key lives longer than r0 promises: a stated start and expiry at most 25 hours apart;
- every key is in r0's public key log, and the log itself passes the same check as `r0 keylog`.

The lifetimes are published by r0's gateway and are not in the key log; the key log shows only when each key was added.
The command exits with 1 if any check fails. `--json` prints the keys and the checks as JSON.

## Run a witness

```
node r0.mjs witness --key witness.key --state witness-head.json --name your-name
```

One run checks r0's key log like `keylog` does, and that it only grew since your last run. Then it signs the head
with your witness key and sends that signature to r0. It never signs a log that failed a check; it prints the
failure instead, which is evidence worth keeping. The key file is created on the first run (readable only by you);
the last line prints your witness key, which is what others pin. Since r0 publishes standard checkpoints, the
signature is a standard Ed25519 checkpoint cosignature, so the name may be a URL-like name such as
`example.org/r0-witness`, and the key is printed in the standard form `name+keyid+key`; `--witness` accepts that form
for `keylog`. Run it from cron, for example hourly. It needs no open port.

The state file is written before the signature is sent, whatever r0 answers. So even if r0 kept a signature and
reported an error, the next run starts from that head and refuses any log that does not extend it: one witness key
can never sign two different logs of the same size.

## Check a shared answer

```
node r0.mjs verify-share 'https://app.r0.computer/#/s/...'
node r0.mjs verify-share r0-shared-answer-2026-12-23.json
```

The same checks as the app's share page, on your computer: the shown text against the receipt, r0's two signatures,
the enclave signature, what the sender's device checked before sending, the key log and the record on Base. When the
share carries the enclave's reply (NEAR models, see [Shared answers](receipts.html#proof-that-the-enclave-wrote-the-words)),
the reply is hashed, compared with the hash the enclave signed and opened with the key in the share, and the words must
match. The text is printed only if every check passes; exit code 1 otherwise. `node r0.mjs verify FILE` also takes a
shared file. In the SDK: `await r0.receipts.verifyShare(linkOrFileText)`.

## Redo an attestation check from saved evidence

```
node r0.mjs verify-evidence r0-evidence-1a2b3c4d.json
node r0.mjs verify-evidence r0-evidence-1a2b3c4d.json --fresh
```

The evidence file comes from an answer's checks in the app (**Download attestation evidence**), or from the
command line: `node r0.mjs verify-enclave --model ID --save-evidence FILE` keeps the raw evidence of that check
(same format) next to its result. Without flags the
check runs offline, as at the time of the answer, using only the file: the Intel quote and its recorded collateral,
the nonce your device chose, the compose and deploy log, and NVIDIA's signed GPU result. With `--fresh` it is judged
today: new collateral comes straight from Intel's PCS (not through r0) and r0's current list of blocked inference
builds is applied, so revocations published since then count. Exit code 1 means the check failed.

## Signed attestation results (EAR)

```
node r0.mjs ear
node r0.mjs verify-enclave --model Qwen/Qwen3.6-35B-A3B-FP8 --ear
node r0.mjs verify-enclave --model Qwen/Qwen3.6-35B-A3B-FP8 --ear --ear-key my-ear.key
```

`r0 ear` downloads r0's signed results from its status watcher (one per enclave, IETF RATS EAR format, JWT signed
with EdDSA) and checks each signature against the key in `/api/config`; `r0 keylog` checks that this key is in r0's
public key log. `verify-enclave --ear` prints the result of a check run on your computer in the same format: as a
claims-set, or signed with your own key (the key file is created on first use; its public key is printed). See
[Verify it yourself](verify.html#r0-policy-v1) for how checks map to the result.

## Status

```
node r0.mjs status
```

Prints r0's own attestation checks of each model and provider over the last 24 hours (the same data as the app's
status page), and every change in their measured software seen in the last 7 days: enclave measurement, container
configuration, latest deployed code, inference engine or code release. A model served by several enclaves at once
(each with its own measurement and firmware) answers from either one; moving between values seen in the last day is
not listed again, while a value never seen before, or one back after more than a day, is. The status page (and the
`variants` list in `/api/status`) shows each such enclave variant of the last 7 days with when r0 first and last saw it.

## Hardware advisories

```
node r0.mjs advisories [--json]
```

Prints the hardware advisory table built into this CLI, the same one the app applies (Verify this app, Hardware
advisories). For each advisory: whether r0 checks it with its own floor (AMD SEV-SNP: the SNP firmware security
version per product line, or AMD's mitigation bit), with the vendor's own verdict (Intel, from its signed TCB info) or
cannot check it at all (a fix no attestation report shows), with the vendor's page and the date r0 last read it. Then
the inference engine advisories: for each, the engine, the CVE, what it allows and which versions it affects; a
warning when the attested data states an affected version (today r0's providers state none). With `--json`, engine
rows have `how: "engine-version"`. No network request.

## Delete the synced copy from another computer

```
node r0.mjs sync-delete -              (paste the sync code, then Ctrl+D)
node r0.mjs sync-delete --code-file FILE
```

For a lost or stolen device: deletes the encrypted synced copy on r0's server with only your sync code, from any
computer. The code is read from standard input or a file, never from the command line, so it does not stay in your
shell history. Before the code is sent, the command checks r0's public key log, and the request goes through the
relay like everything else; if the log check fails, nothing is sent. With `--state FILE` it also checks that the
log only grew since the head saved there, and saves the new head. Exit 0 when the copy was deleted or there was
none. Your other devices keep their own chats, and one that still has sync on uploads them again; turn sync off there
too, or use panic wipe on it.

## Options

| Option | Meaning |
|---|---|
| `--api URL` | The r0 API to use. Default `https://app.r0.computer/api`. Point it at a [relay](relay.html) to keep r0 from seeing your IP address. |
| `--json` | Print the full result as JSON. |
| `--relay URL` | Send every encrypted request to this OHTTP relay (a third party's) instead of r0's own. See [Standard OHTTP relays](relay.html#standard-ohttp-relays). |
| `--config FILE` | Use a configuration saved with `r0 save-config FILE` instead of fetching it, so a run with `--relay` makes no direct request to r0 (see [Standard OHTTP relays](relay.html#standard-ohttp-relays)). |
| `--plain-ohttp` | Use plain RFC 9458 messages, for relays that do not pass the chunked form. Answers arrive whole and without forward secrecy on the relay layer. |

## Use it from code

The same file is an ES module:

```js
import { verifyReceiptFile, verifyEnclave, verifyAppBuild, verifyKeyLog, status, chat } from './r0.mjs';

const v = await verifyEnclave({ model: 'Qwen/Qwen3.6-35B-A3B-FP8' });
console.log(v.state, v.identity?.measurement);
```

Each function returns a list of checks, each with a status of pass, warn, fail or skip, and says who did the check.

`chat({ question, model, receipt: true })` sends a question after the same checks as `r0 chat` and returns
`{ sent, checks, answer, receipt }`; `sent` is false and nothing left your computer when a check failed.
