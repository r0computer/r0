#!/bin/bash
# Stack for tests/browser/phalarelay.mjs (PHALA-relay part 1, local stand-in only; nothing here reaches Phala or Base):
#   start       fake Base node on 127.0.0.1:18546 (the app contract allows the relay's code hash, owned by r0's delay contract),
#               demo stack on 14175/18789 with the app built for the enclave relay at 127.0.0.1:18790
#   relay-up    the relay (dist/relay/r0-relay.mjs) in simulated enclave mode on 18790
#   relay-down  stops it
#   stop        stops everything
set -euo pipefail
cd "$(dirname "$0")/../.."
APP=0xabababababababababababababababababababab
OWNER=0x638F3ddC0D44Eb30CBc999de1700D96Fe40195B7
HASH=$(cat infra/phala-relay/compose-hash.txt)
TOKEN=local-test-token-not-a-secret
busy() { (exec 3<>/dev/tcp/127.0.0.1/$1) 2>/dev/null; }
case "${1:-start}" in
  start)
    busy 18546 || { R0_HASH=$HASH R0_APP=$APP setsid nohup node --input-type=module -e '
      // Base for PHALA-relay2: the app contract allows the relay hash and is owned by r0 delay contract (real runtime
      // code); one new hash waits (it can start on 5 January 2027, 14:00 UTC), announced in block 777.
      import http from "node:http";
      import { fakeRelayChain } from "./packages/attest/test/fakeRelayChain.mjs";
      const chain = fakeRelayChain({ app: process.env.R0_APP, compose: process.env.R0_HASH,
        waiting: [{ hash: "5e".repeat(32), readyAt: 1799157600, block: 777, tx: "0x" + "c4".repeat(32), source: "https://github.com/r0computer/r0/compare/relay-v1...relay-v2" }] });
      http.createServer((q, s) => { let b = ""; q.on("data", (c) => b += c); q.on("end", () => {
        const one = (j) => { try { return { jsonrpc: "2.0", id: j.id, result: chain.rpc(j.method, j.params) }; } catch (e) { return { jsonrpc: "2.0", id: j.id, error: { code: -32601, message: String(e.message) } }; } };
        const j = JSON.parse(b); s.setHeader("content-type", "application/json"); s.end(JSON.stringify(Array.isArray(j) ? j.map(one) : one(j))); }); }).listen(18546, "127.0.0.1");
    ' >/tmp/r0t-phala-node.log 2>&1 </dev/null & echo $! >/tmp/r0t-phala-node.pid; }
    R0_PV_PORT=14175 R0_GW_PORT=18789 R0_RPC_BASE=http://127.0.0.1:18546 \
      VITE_R0_ENCLAVE_RELAY=http://127.0.0.1:18790 VITE_R0_RELAY_SIMULATED=1 \
      R0_ENCLAVE_RELAY="{\"origin\":\"http://127.0.0.1:18790\",\"appContract\":\"$APP\",\"chainId\":8453,\"owner\":\"$OWNER\"}" \
      R0_ENCLAVE_RELAY_COMPOSE=$HASH R0_ENCLAVE_RELAY_TOKEN_SHA256=$(printf %s "$TOKEN" | sha256sum | cut -c1-64) \
      bash scripts/demo-stack.sh start ;;
  relay-up)
    busy 18790 && exit 0
    [ -f dist/relay/r0-relay.mjs ] || node scripts/bundle-node.mjs packages/relay/src/relay.ts dist/relay/r0-relay.mjs
    R0_RELAY_ENCLAVE=1 R0_RELAY_SIMULATED=$HASH R0_GATEWAY=http://127.0.0.1:18789 HOST=127.0.0.1 PORT=18790 R0_RELAY_TLS_PORT=18791 \
      R0_RELAY_CORS=http://127.0.0.1:14175 R0_RELAY_TOKEN=$TOKEN \
      setsid nohup sh -c 'echo $$ >"$0"; exec node dist/relay/r0-relay.mjs' /tmp/r0t-phala-relay.pid >/tmp/r0t-phala-relay.log 2>&1 </dev/null &
    for i in $(seq 30); do busy 18790 && break; sleep 0.2; done ;;
  relay-down)
    [ -f /tmp/r0t-phala-relay.pid ] && kill "$(cat /tmp/r0t-phala-relay.pid)" 2>/dev/null || true; rm -f /tmp/r0t-phala-relay.pid
    for i in $(seq 30); do busy 18790 || break; sleep 0.2; done ;;
  stop)
    bash "$0" relay-down
    [ -f /tmp/r0t-phala-node.pid ] && kill "$(cat /tmp/r0t-phala-node.pid)" 2>/dev/null || true; rm -f /tmp/r0t-phala-node.pid
    R0_PV_PORT=14175 R0_GW_PORT=18789 bash scripts/demo-stack.sh stop ;;
esac
