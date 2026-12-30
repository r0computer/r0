# Testing notes

## Upgrade check (data from an older app build)

Users keep their vault (chats, folders, personas, credits, receipts) in the browser while the app is updated under
them. `tests/browser/upgrade.mjs` checks that data saved by an older build opens in the current one:

1. Check out an older commit in its own worktree (outside `chat/`), install its dependencies, and give it the fork
   folders under the names it used then (some forks were renamed later; take each fork's commit from that day).
2. Start the old build on spare ports: `R0_GW_PORT=18799 R0_PV_PORT=14179 bash scripts/demo-stack.sh start` (in the
   old worktree), then `node tests/browser/upgrade.mjs create http://127.0.0.1:14179/ <profile> <out>`: a device-key
   vault, two chats and an encrypted backup file, in a browser profile kept on disk.
3. Stop it and start the current build on the same ports with `R0_KEEP_DATA=1` (same origin, so the same browser
   storage; the gateway keeps its key log, or the device would rightly see a rewritten log and block sending).
4. `node tests/browser/upgrade.mjs check http://127.0.0.1:14179/ <profile> <out>`: the vault opens without a new
   setup, both chats and their messages are there, a new message in an old chat survives a restart, no page-watch
   notice, and the old backup file restores on a fresh profile.

Screenshots in this test keep the caret (`caret: 'initial'`): Playwright otherwise hides it by setting a style on
every input, which r0's page watch rightly reports as a change from outside.

Last run: 2026-12-24, build of 2026-12-20 (cce156f) to the current one: all checks pass. The run found one bug that
has nothing to do with upgrades (T73 in security.md: a message sent right after tapping another chat went into the
chat left behind), now covered by `tests/browser/chatswitch.mjs`.

## Profile check (the live app's profile in a new build, and back)

`tests/browser/profile.mjs` is the full version of the upgrade check for a new look of the app: one browser profile
and one virtual passkey go from the live build to the new one and back again. Make two worktrees (outside `chat/`),
OLD at `main` and NEW at the branch to check, link `node_modules` into each (the root one and every
`packages/*/node_modules`), then:

    node tests/browser/profile.mjs <oldWorktree> <newWorktree> <outDir>

It starts and stops the stacks itself on ports 14179/18799 (the second and third start with `R0_KEEP_DATA=1`) and
opens `http://localhost:14179/` (localhost, for the passkey).

1. OLD: intro, passkey lock, the free credits, two chats, a folder holding one of them, Spell check on, Contrast
   Stronger, a wallet on this device, sync on and one sync.
2. NEW: unlock with the passkey; both chats with their answers, the folder with its chat, the balance (account row
   and the credits at the foot), lock and wallet address in Account, the Settings rows (Spell check on, Contrast
   Stronger, Sync On) and the settings in effect on the page; a new message in an old chat, and Sync now sends it to
   the gateway's mailbox.
3. OLD again (the way back): unlock; the same items, the message sent on NEW, the balance NEW left, Sync now works.

Every step fails on a page error, a console error or the page-watch notice; screenshots per step in `<outDir>`. A
run takes about 40 seconds. Last run: 2026-12-29, main (d3c9e39) to app-look (b26053f) and back: all checks pass.

## Rollback drill (an older gateway on today's data)

Every deploy keeps the build it replaces in `~/work/releases/<utc-time>/` (the last 10): the app, the gateway, the
pages of the proof, api and agents hosts, and a `contents` file naming the app commit, its root and the gateway
commit. `scripts/rollback.sh <dir>` puts them back, reloads the gateway, checks the public `/api/config` and says
whether the restored root is in the published list (Verify this app). It never takes back data the gateway wrote
(`.data`, the proof host's `batches*.json`).

A rollback only helps if the older gateway still reads the data today's gateway wrote. `scripts/rollback-drill.sh
[release dir ...]` checks that without touching production: each snapshot's gateway runs where `rollback.sh` puts it
(`dist/gateway/`, so with today's packages) on a copy of `.data`, on 127.0.0.1:18899, with an empty secrets folder
(no provider or chain key, so no model request and no transaction) and no anchoring; then today's gateway runs on what
it left. It fails when a gateway does not answer health, config, status and receipts/batches, when a package is
missing, when a data file disappears, or when the key log loses or changes an entry. `tools/ship.sh` runs it on the
snapshot each deploy makes (a warning, never undoes the deploy).

Last run: 2026-12-24, all 10 snapshots (05:05 to 09:19 UTC) pass. It found that the snapshot's `prev-commit` file
named the build deployed after it, not the one inside (now `contents`; older snapshots: read the commit from
`app/build-manifest.json`), and that the proof, api and agents pages were not kept at all.

## Launch card fuzz (SA-lcardfuzz)

`packages/attest/test/launchCardFuzz.test.ts` builds an honest launch card (suggestions, another name, a change with a
warning, a check, the lock), then makes 3,000 seeded random changes of 1 to 3 edits each (flip or cut a string, change a
number, swap in another value from the card, drop, duplicate or swap entries) and 400 changed links. Each changed card
must either be refused (shape check, the offline check, or a receipt verdict other than "verified") or show exactly what
the honest card shows, with the same signed receipts. A failure prints the seed that repeats it.

First run, 2026-12-24: no changed card showed other content. 2,973 of 3,000 were refused; the 27 accepted were harmless
(a duplicated opened message, the unsigned receipt format number, and one r0 signature with its last hex digit cut,
which the signature library read as the same signature). The shape check now takes r0's signature only as exactly 65
bytes, so a receipt in a link or card has one form.

## A tab left open across a deploy (SA-staletab)

A deploy replaces the whole app folder, and the web server answers a missing file with the app page, so the old
build's files are gone the moment a new build is live. A tab opened before the deploy still runs the old build and
loads some parts on demand (the launch planner, PDF reading, wallet parts, backups, the receipt check on Base).
`node tests/browser/staletab.mjs <demo stack url> <out dir>` serves a copy of the build the way production does, opens
the app with the offline worker, deploys a build without the files the tab has not loaded yet, lets a second tab
bring in the new worker, and then uses the first tab: every on-demand screen opens and a message is answered and
checked. Then it removes the older build caches as well: a screen not opened yet must say that r0 was updated, with
a Reload button (not "check the connection").

Found 2026-12-24: the new worker deleted the old build's cache as soon as it took over, so the launch planner in an
open tab said "This page could not be loaded. Check the connection and reload." The worker now keeps the caches of
the last three builds and serves `/assets/` files from them (those names carry a hash of their content), and a part
that still cannot load says whether r0 was updated or the connection is down. Passes on Chromium and WebKit (iPhone).

## Swap on a phone, on a Base mainnet fork (SWAP-phone)

`tests/browser/swapphone.mjs` runs the whole mainnet swap at iPhone size against a local anvil fork of Base mainnet:
real Uniswap pools, real Chainlink feeds and real USDC on the fork, nothing mocked in r0's quote, simulation, price
checks or second check. The wallet in the page behaves like MetaMask's mobile app browser (`isMetaMask`, EIP-6963,
starts on Ethereum, code 4001 for a refusal, no EIP-5792 batching, its own node for reads) and signs with a throwaway
key made for each run, on the fork only. No real phone and no real funds are used.

Steps: wallet-signature sign-in (declined once, then signed), connect, "buy 2 USDC of ETH", the card (Base mainnet, real
funds, fixed addresses), a refused network switch, too little ETH for the fee (stopped before the wallet is asked), a
price moved by about 1.5% in every pool tier after the card was shown, a declined approval, approve + swap with the
arrived ETH checked against the card's minimum and the allowance back to 0, then the app closed between approve and swap
and reopened (one swap, no second approval). The fork is snapshotted at the start and reverted at the end.

```
anvil --fork-url https://base-rpc.publicnode.com --host 127.0.0.1 --port 18545 --chain-id 8453 --silent &
R0_TRADE_MAINNET=1 R0_RPC_BASE=http://127.0.0.1:18545 bash scripts/demo-stack.sh start
R0_DEVICE=iphone node tests/browser/swapphone.mjs http://127.0.0.1:14173/ /tmp/r0-swapphone
R0_BROWSER=webkit R0_DEVICE=iphone node tests/browser/swapphone.mjs http://127.0.0.1:14173/ /tmp/r0-swapphone-wk
```

It shares port 18545 with the other wallet tests: stop anvil before running those.
