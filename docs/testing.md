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
