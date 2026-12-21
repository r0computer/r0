#!/bin/bash
# Item 109: rebuilds the command line (r0.mjs), the client for web pages (r0-browser.mjs), the npm package's Node file (node.mjs) and the relay (r0-relay.mjs) from one commit in a clean temporary
# worktree and compares their SHA-256 with the `download` entries of r0's public key log that name that commit.
# Usage: scripts/rebuild-download.sh <commit> [key log URL, default http://127.0.0.1:8787]
# Limits: npm packages come from this checkout's node_modules (refused if package-lock.json differs from the commit's),
# and r0's forks are used as they are now in ~/work/forks.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO=$PWD
C=$(git rev-parse --verify "${1:?usage: rebuild-download.sh <commit> [api]}^{commit}")
API=${2:-http://127.0.0.1:8787}
if ! git diff --quiet "$C" -- package-lock.json; then echo "package-lock.json differs from $C: install that commit's packages first" >&2; exit 2; fi
# Same depth as this repo (~/work/<dir>), so the relative paths esbuild writes into the bundle are the same.
W="$(dirname "$REPO")/.rebuild-${C:0:12}-$$"
OUT=$(mktemp -d)
cleanup() { git -C "$REPO" worktree remove --force "$W" >/dev/null 2>&1 || rm -rf "$W"; git -C "$REPO" worktree prune; rm -rf "$OUT"; }
trap cleanup EXIT
git worktree add -q --detach "$W" "$C"
cp -a node_modules "$W/node_modules"   # a copy, not a link: a link would change the paths in the bundle
(cd "$W" && node scripts/bundle-node.mjs packages/cli/src/r0.ts "$OUT/r0.mjs" --all >/dev/null \
         && { [ ! -f packages/cli/src/browser.ts ] || node scripts/bundle-node.mjs packages/cli/src/browser.ts "$OUT/r0-browser.mjs" --browser >/dev/null; } \
         && { [ ! -f packages/cli/src/client.ts ] || node scripts/bundle-node.mjs packages/cli/src/client.ts "$OUT/node.mjs" --all >/dev/null; } \
         && node scripts/bundle-node.mjs packages/relay/src/relay.ts "$OUT/r0-relay.mjs" >/dev/null)
fail=0
for f in r0.mjs r0-browser.mjs node.mjs r0-relay.mjs; do
  [ -f "$OUT/$f" ] || continue   # a commit from before the browser client
  h=$(sha256sum "$OUT/$f" | cut -d' ' -f1)
  rc=0; note=$(node scripts/keylog-download.mjs "$h" "$API") || rc=$?
  case $rc in
    0) case $note in *"commit ${C:0:12}"*) r=same-commit ;; *) r=other-commit ;; esac ;;
    1) r=missing ;;
    *) echo "the key log at $API could not be read" >&2; exit 2 ;;
  esac
  case $r in
    same-commit)  echo "ok   $f $h (logged for commit ${C:0:12})" ;;
    other-commit) echo "ok   $f $h (logged, under another commit with the same file)" ;;
    *)            echo "FAIL $f $h is not a logged download"; fail=1 ;;
  esac
done
exit $fail
