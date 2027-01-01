# r0

r0 is verifiable privacy for AI. You chat with open models that run inside verified hardware enclaves (confidential
computing on the CPU and GPU). Before your device sends anything, it checks the enclave's hardware report itself and
encrypts the message to a key that only that enclave holds. r0's servers relay ciphertext; they cannot read your
messages or the answers. Text answers from Verified models come with a receipt you can check later, and receipt
batches are anchored on Base.

The app runs at [app.r0.computer](https://app.r0.computer). Documentation: [docs.r0.computer](https://docs.r0.computer).

## What is in this repository

| Path | What it is |
|---|---|
| `packages/app` | The web app (Preact + Vite): encrypted local history, the attestation checks, the model picker, receipts. |
| `packages/attest` | Attestation and encryption library shared by the app, the gateway and the command line: Intel TDX, AMD SEV-SNP and NVIDIA GPU evidence checks, Oblivious HTTP, end-to-end encryption to the enclave, receipts. |
| `packages/gateway` | The r0 gateway: relays encrypted requests to the inference providers, signs receipts, keeps the public key log, anchors receipt batches onchain. |
| `packages/relay` | A relay a third party can run between users and the gateway, so the gateway does not see user IP addresses. |
| `infra/phala-relay` | Soon: the relay packaged for an Intel TDX enclave at Phala Cloud. r0 deploys it; its code is inside the compose file and its hash is approved on Base, and new code can start only 48 hours after it is announced (`contracts/src/R0RelayDelay.sol`). Our relay can't log your IP address with your chats. Phala's gateway opens this connection, so Phala's network sees your IP address. A web page cannot see which certificate it got. The SDK and the command line can, and they check it. Opening the app and taking free credits still reach r0 directly, and while few people use it, r0 could match requests to people by their time. A model's check goes through the relay in use. The public Base node mainnet.base.org sees your IP address whenever your device checks the relay: when the app opens, every 9 minutes while it is open and when the page comes back after that. |
| `packages/cli` | `r0`, the command line (verify receipts, enclaves and app builds) and the client published as `@r0computer/sdk`. |
| `packages/code` | r0 code, the terminal coding agent published as `@r0computer/code` (MIT; the npm package's `bin/r0-code.mjs` is built from this folder). |
| `packages/proof` | proof.r0.computer: reads r0's two contracts on Base from the visitor's own browser and checks receipts. |
| `packages/agents` | agents.r0.computer: the public demo of an agent that pays for its own verified answers. |
| `packages/apihome` | The home page of api.r0.computer. |
| `packages/enclave` | The service for running a model in an enclave r0 operates itself (planned). |
| `contracts` | `R0AttestationRegistry` and `R0ReceiptAnchor` (Solidity, Foundry). |
| `docs` | Architecture, security model and threat list, providers, relay, command line. |
| `tests` | Browser end-to-end tests (Playwright) and fixtures. |

Third-party code r0 uses in modified form is published as r0's own npm packages under the `@r0computer` scope
(`@r0computer/verifier`, `crypto`, `post-quantum`, `sigstore`, `tuf`, `onnxruntime-web`, `whisper-tiny-en`), each
from its own `r0-<name>` repository under the same account, with its original licence and notices kept.

## Build

You need Node.js 22 and npm. Everything, r0's own packages included, comes from npm with the versions and hashes
pinned in `package-lock.json`:

```sh
git clone https://github.com/r0computer/r0.git
cd r0
npm ci
(cd packages/app && npx vite build)
```

`scripts/build.sh` runs the full build as deployed: type checks, every unit test, the contract tests (needs Foundry),
the app, the gateway, the relay and the command line, and then builds the app a second time to check that both builds
are identical.

## Check a build against app.r0.computer

Every app build writes `packages/app/dist/build-manifest.json`: the SHA-256 of every file the app serves and one
root hash over that list. The build is reproducible: the same source gives the same files and the same root.

1. Build as above (any folder name works).
2. Compare your root with the live one:

   ```sh
   node -e "console.log(require('./packages/app/dist/build-manifest.json').root)"
   curl -s https://app.r0.computer/build-manifest.json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).root))"
   ```

3. In the app, **Verify this app** hashes the files your browser actually loaded and shows the same root. Each deployed
   root is also written to r0's public key log before it is served (`r0 keylog` checks the log).

Each commit in this repository that follows a deploy is named `Sync: ...` and gives the build root of that deploy, so
a live build can be traced to its source.

## Rebuild the downloads

The command line, the client for web pages, the npm client and the relay are single files, reproducible as well:

```sh
node scripts/bundle-node.mjs packages/cli/src/r0.ts r0.mjs --all
node scripts/bundle-node.mjs packages/cli/src/browser.ts r0-browser.mjs --browser
node scripts/bundle-node.mjs packages/cli/src/client.ts node.mjs --all     # @r0computer/sdk, Node.js
node scripts/bundle-node.mjs packages/relay/src/relay.ts r0-relay.mjs
sha256sum r0.mjs r0-browser.mjs node.mjs r0-relay.mjs
```

Each SHA-256 is in r0's public key log (`node r0.mjs verify-download <file>`). The commit named in the log is r0's own
numbering, not a commit of this repository.

## Contracts (Base, chain id 8453, since 2026-12-21)

| Contract | Address |
|---|---|
| R0AttestationRegistry | [0x3c3d12edac23316012b639f14998db8c6f891880](https://basescan.org/address/0x3c3d12edac23316012b639f14998db8c6f891880) |
| R0ReceiptAnchor | [0x9a9ca74d4927d2b8636e1faaf253b30f5fe58a55](https://basescan.org/address/0x9a9ca74d4927d2b8636e1faaf253b30f5fe58a55) |

Owner (set in the constructor): 0x638F3ddC0D44Eb30CBc999de1700D96Fe40195B7. The gateway's key 0x2AEd70aA992a9652eE0A5B32F2073c32403e9555
may only add enclave records and anchor batches. Both sources are verified as an exact match on Sourcify.

History, Base Sepolia (chain id 84532), 2026-12-20 to 2026-12-21: registry
[0x960fbb82430dc8b908d8413f8e0b5ca482b6e3ef](https://sepolia.basescan.org/address/0x960fbb82430dc8b908d8413f8e0b5ca482b6e3ef), anchor
[0x0f1a3f0e73a25529cb7dc5c2f5b3e7ba96702023](https://sepolia.basescan.org/address/0x0f1a3f0e73a25529cb7dc5c2f5b3e7ba96702023). They were compiled from the
contract source before constructor roles were added; Sourcify holds that source.

Payments: Real USDC on Base since 26 December 2026. Test USDC on Base Sepolia also works, for trying. Swaps from the chat stay on Base Sepolia, the test network.

## Licence

Apache-2.0 (see `LICENSE`), except the two contracts and their test and deploy script under `contracts/`, which are
MIT as deployed: their verified source must stay byte for byte what was compiled. Test fixtures taken from other
projects keep their own licence file next to them.

## Links

- App: https://app.r0.computer
- Docs: https://docs.r0.computer
- Site: https://r0.computer
- Security model and threats: `docs/security.md`
- Report a security problem: `SECURITY.md`
