#!/bin/bash
# Builds the PWA (packages/app/dist) and the gateway bundle (dist/gateway/server.mjs).
set -euo pipefail
cd "$(dirname "$0")/.."
# Steps that do not depend on each other run side by side; the unit tests (which use all cores) run after them. Each
# step's output is shown when it ends, and any failure stops the build.
CHECK=$(mktemp -d)
trap 'rm -rf "$CHECK"' EXIT   # review 110: removed on any exit; bundler errors stay visible
PIDS=(); NAMES=()
step() { local name=$1; shift; ( "$@" ) > "$CHECK/$name.log" 2>&1 & PIDS+=($!); NAMES+=("$name"); }
finish() {
  local bad=0 i
  for i in "${!PIDS[@]}"; do
    if wait "${PIDS[$i]}"; then cat "$CHECK/${NAMES[$i]}.log"; else cat "$CHECK/${NAMES[$i]}.log" >&2; echo "build step failed: ${NAMES[$i]}" >&2; bad=1; fi
  done
  PIDS=(); NAMES=()
  [ "$bad" = 0 ] || exit 1
}
contracts() { (cd contracts && forge test -q) && node scripts/contract-code.mjs --check; }
app() { cd packages/app && npx vite build; }
app_again() { cd packages/app && R0_OUT_DIR="$CHECK/app" npx vite build > /dev/null; }
step types npx tsc -p .
step contracts contracts
step app app
step proof npx vite build packages/proof   # X1: proof.r0.computer
step apihome npx vite build packages/apihome   # X3-home: api.r0.computer
step agents npx vite build packages/agents   # X7: agents.r0.computer
finish
node scripts/app-weight.mjs   # SA-weight: first-load code budget; one-screen code stays out of the chat
# Reproducibility gate: a second build of the same source must give the same files (same manifest root hash).
step app-again app_again
step gateway node scripts/bundle-node.mjs packages/gateway/src/server.ts dist/gateway/server.mjs
step agentdemo node scripts/bundle-node.mjs packages/cli/src/demoAgent.ts dist/agent-demo/r0-demo-agent.mjs   # X7
step boxagent node scripts/bundle-node.mjs packages/cli/src/boxAgent.ts dist/agent-demo/r0-box-agent.mjs   # BOX-page
step testnet node scripts/bundle-node.mjs packages/gateway/src/testnetDeployCli.ts dist/gateway/testnet-deploy.mjs
step relay node scripts/bundle-node.mjs packages/relay/src/relay.ts dist/relay/r0-relay.mjs
step cli node scripts/bundle-node.mjs packages/cli/src/r0.ts dist/cli/r0.mjs --all
step browser node scripts/bundle-node.mjs packages/cli/src/browser.ts dist/cli/r0-browser.mjs --browser
step enclave node scripts/bundle-node.mjs packages/enclave/src/server.ts dist/enclave/r0-enclave.mjs --all
step forwarder node scripts/bundle-node.mjs packages/enclave/src/forwarder.ts dist/enclave/r0-forwarder.mjs --all   # S1-seal, prepared
step provision node scripts/bundle-node.mjs packages/enclave/src/provision.ts dist/enclave/r0-provision.mjs --all   # S1-seal, the owner tool
step forwarder-again node scripts/bundle-node.mjs packages/enclave/src/forwarder.ts "$CHECK/r0-forwarder.mjs" --all
# Item 109: the downloads too: a second bundle of the command line and the relay must give the same bytes.
step cli-again node scripts/bundle-node.mjs packages/cli/src/r0.ts "$CHECK/r0.mjs" --all
step browser-again node scripts/bundle-node.mjs packages/cli/src/browser.ts "$CHECK/r0-browser.mjs" --browser
step relay-again node scripts/bundle-node.mjs packages/relay/src/relay.ts "$CHECK/r0-relay.mjs"
finish
A=$(node -e "console.log(require('./packages/app/dist/build-manifest.json').root)")
B=$(node -e "console.log(require('$CHECK/app/build-manifest.json').root)")
if [ "$A" != "$B" ]; then echo "build is not reproducible: $A != $B" >&2; exit 1; fi
echo "reproducible build: root $A"
cmp -s "$CHECK/r0.mjs" dist/cli/r0.mjs && cmp -s "$CHECK/r0-browser.mjs" dist/cli/r0-browser.mjs && cmp -s "$CHECK/r0-relay.mjs" dist/relay/r0-relay.mjs || { echo "downloads are not reproducible" >&2; exit 1; }
cmp -s "$CHECK/r0-forwarder.mjs" dist/enclave/r0-forwarder.mjs || { echo "the Shielded forwarder bundle is not reproducible" >&2; exit 1; }
echo "reproducible downloads: r0.mjs $(sha256sum dist/cli/r0.mjs | cut -c1-16)… r0-browser.mjs $(sha256sum dist/cli/r0-browser.mjs | cut -c1-16)… r0-relay.mjs $(sha256sum dist/relay/r0-relay.mjs | cut -c1-16)…"
step sdk scripts/sdk-package.sh   # X3f: @r0computer/sdk, packed and checked; published by tools/npm-publish.sh
finish
npx vitest run
