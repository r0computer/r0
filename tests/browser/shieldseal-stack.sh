#!/bin/bash
# Stack for tests/browser/shieldseal.mjs (PHALA-shield part 1, local stand-in only; nothing here reaches Phala, a
# provider or Base):
#   start   fake provider on 127.0.0.1:18793 (echoes the last message, reports a dated model name and token counts),
#           the forwarder (packages/enclave/src/forwarder.ts) in labelled simulation on 18792 with a test provider key,
#           demo stack on 14176/18791 with R0_DEMO_SHIELDED=1, the trial, and the sealed path (forwarder.env)
#   stop    stops everything
set -euo pipefail
cd "$(dirname "$0")/../.."
COMPOSE=5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e
TOKEN=gw-local-test-token-not-a-secret-0123456789
SEC=/tmp/r0t-sec-14176
busy() { (exec 3<>/dev/tcp/127.0.0.1/$1) 2>/dev/null; }
case "${1:-start}" in
  start)
    busy 18793 || { setsid nohup node --input-type=module -e '
      import http from "node:http";
      http.createServer((q, s) => { let b = ""; q.on("data", (c) => b += c); q.on("end", () => {
        const j = JSON.parse(b), said = j.messages.at(-1).content;
        const ev = (x) => `data: ${JSON.stringify(x)}\n\n`;
        s.writeHead(200, { "content-type": "text/event-stream" });
        s.end(ev({ model: j.model + "-20260101", choices: [{ delta: { content: "Sealed echo: " } }] }) + ev({ choices: [{ delta: { content: said } }] })
          + ev({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { cost: 0.0001, prompt_tokens: 40, completion_tokens: 12 } }) + "data: [DONE]\n\n");
      }); }).listen(18793, "127.0.0.1");
    ' >/tmp/r0t-seal-provider.log 2>&1 </dev/null & echo $! >/tmp/r0t-seal-provider.pid; }
    [ -f dist/forwarder/r0-forwarder.mjs ] && [ dist/forwarder/r0-forwarder.mjs -nt packages/enclave/src/forwarder.ts ] || node scripts/bundle-node.mjs packages/enclave/src/forwarder.ts dist/forwarder/r0-forwarder.mjs >/dev/null
    busy 18792 || { R0_ENCLAVE_SIMULATED=1 R0_COMPOSE_HASH=$COMPOSE R0_UPSTREAM=http://127.0.0.1:18793/v1/chat/completions \
      R0_PROVIDER_KEY=fake-provider-key-for-local-tests R0_GATEWAY_TOKEN=$TOKEN HOST=127.0.0.1 PORT=18792 \
      setsid nohup sh -c 'echo $$ >"$0"; exec node dist/forwarder/r0-forwarder.mjs' /tmp/r0t-seal-fw.pid >/tmp/r0t-seal-fw.log 2>&1 </dev/null & }
    mkdir -p $SEC && chmod 700 $SEC
    printf 'R0_FORWARDER_URL=http://127.0.0.1:18792\nR0_FORWARDER_TOKEN=%s\nR0_FORWARDER_COMPOSE=%s\n' "$TOKEN" "$COMPOSE" >$SEC/forwarder.env
    for i in $(seq 30); do busy 18792 && break; sleep 0.2; done
    R0_PV_PORT=14176 R0_GW_PORT=18791 R0_DEMO_SHIELDED=1 R0_SHIELDED_TRIAL=1 R0_SHIELDED_SEAL=1 bash scripts/demo-stack.sh start ;;
  stop)
    for f in /tmp/r0t-seal-fw.pid /tmp/r0t-seal-provider.pid; do [ -f $f ] && kill "$(cat $f)" 2>/dev/null || true; rm -f $f; done
    R0_PV_PORT=14176 R0_GW_PORT=18791 bash scripts/demo-stack.sh stop ;;
esac
