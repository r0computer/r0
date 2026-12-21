#!/bin/bash
# Temporary local anvil fork of Base Sepolia (127.0.0.1:18545): deploy contracts, run the onchain demo.
# Usage: scripts/anvil-fork.sh [keep-seconds]   (anvil is stopped afterwards; only the gateway may keep running)
set -euo pipefail
cd "$(dirname "$0")/.."
source ~/work/.secrets/testnet.env
KEEP="${1:-0}"
RPC=http://127.0.0.1:18545
anvil --fork-url https://sepolia.base.org --host 127.0.0.1 --port 18545 --chain-id 84532 --silent > /tmp/r0-anvil.log 2>&1 &
APID=$!
trap 'kill $APID 2>/dev/null || true' EXIT
for i in $(seq 1 30); do cast chain-id --rpc-url $RPC >/dev/null 2>&1 && break; sleep 1; done
cast rpc anvil_setBalance "$TESTNET_ADDRESS" 0x8AC7230489E80000 --rpc-url $RPC >/dev/null   # 10 test ETH on the fork only
(cd contracts && forge script script/Deploy.s.sol --rpc-url $RPC --private-key "$TESTNET_PRIVATE_KEY" --broadcast -q) > /tmp/r0-deploy.log 2>&1
REG=$(jq -r '.transactions[] | select(.contractName=="R0AttestationRegistry") | .contractAddress' contracts/broadcast/Deploy.s.sol/84532/run-latest.json)
ANC=$(jq -r '.transactions[] | select(.contractName=="R0ReceiptAnchor") | .contractAddress' contracts/broadcast/Deploy.s.sol/84532/run-latest.json)
mkdir -p contracts/deployments
BLOCK=$(cast block-number --rpc-url $RPC)
printf '{"network":"anvil-fork","chainId":84532,"registry":"%s","anchor":"%s","deployer":"%s","blockNumber":%s,"note":"local anvil fork of Base Sepolia, not public"}\n' "$REG" "$ANC" "$TESTNET_ADDRESS" "$BLOCK" > contracts/deployments/anvil-fork.json
cat contracts/deployments/anvil-fork.json
npx esbuild tools/anvil-demo.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/tools/anvil-demo.mjs --log-level=warning
node dist/tools/anvil-demo.mjs $RPC contracts/deployments/anvil-fork.json contracts/deployments/anvil-fork-demo.json
ANVIL_DEPLOYMENT=contracts/deployments/anvil-fork.json ANVIL_RPC=$RPC npx vitest run packages/gateway/test/onchain.test.ts
if [ "$KEEP" -gt 0 ]; then echo "keeping anvil for $KEEP s"; sleep "$KEEP"; fi
