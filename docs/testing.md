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
