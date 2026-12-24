#!/bin/bash
# Local demo stack for the browser tests: mock-upstream gateway on 127.0.0.1:$R0_GW_PORT (default 18787) and the built
# app on 127.0.0.1:$R0_PV_PORT (default 14173; vite preview proxies the API to the gateway).
# Usage: scripts/demo-stack.sh start|stop (R0_KEEP_DATA=1: see below). Refuses to start when a port is already taken (an old stack still running
# would otherwise answer the tests while the new build is never served).
# The servers are fully detached (setsid, no inherited output), so piping this script's output never hangs.
# Data and secrets live in /tmp/r0t-*; nothing here touches production.
set -euo pipefail
cd "$(dirname "$0")/.."
GW=${R0_GW_PORT:-18787}; PV=${R0_PV_PORT:-14173}
S=$([ "$PV" = 14173 ] && echo "" || echo "-$PV")   # file suffix for a second stack
DATA=/tmp/r0t-data$S
busy() { (exec 3<>/dev/tcp/127.0.0.1/$1) 2>/dev/null; }
case "${1:-start}" in
  start)
    for p in $GW $PV; do if busy $p; then echo "port $p is already in use (an old demo stack?); not starting" >&2; exit 1; fi; done
    (cd packages/app && npx vite build --logLevel error >/tmp/r0t-build$S.log 2>&1 </dev/null)
    node scripts/bundle-node.mjs packages/gateway/src/server.ts dist/gateway-test/server.mjs >/dev/null
    # R0_KEEP_DATA=1 keeps the gateway's data (key log, credits) from the last stack on these ports: tests/browser/upgrade.mjs
    # swaps an old build for the current one, and a fresh key log would rightly read as a rewritten one on the device.
    [ "${R0_KEEP_DATA:-0}" = 1 ] || rm -rf "$DATA"
    mkdir -p /tmp/r0t-sec$S "$DATA" && chmod 700 /tmp/r0t-sec$S
    R0_SECRETS=/tmp/r0t-sec$S R0_DATA=$DATA R0_DEPLOYMENTS=/tmp/r0t-none R0_AUTO_DEPLOY=0 \
      R0_APP_MANIFEST=$PWD/packages/app/dist/build-manifest.json PORT=$GW R0_ANCHOR_MS=99999999 \
      setsid nohup sh -c 'echo $$ >"$0"; exec node dist/gateway-test/server.mjs' /tmp/r0t-gw$S.pid >/tmp/r0t-gw$S.log 2>&1 </dev/null &
    # each server writes its own pid (setsid may fork, so $! would be the wrong process)
    (cd packages/app && R0_GW=http://127.0.0.1:$GW setsid nohup sh -c 'echo $$ >"$0"; exec node ../../node_modules/.bin/vite preview --bypass-lock --host 127.0.0.1 --port "$1" --strictPort' /tmp/r0t-pv$S.pid $PV >/tmp/r0t-pv$S.log 2>&1 </dev/null &) >/dev/null 2>&1 </dev/null
    for i in $(seq 60); do curl -sf -o /dev/null http://127.0.0.1:$PV/api/config && break; sleep 1; done
    curl -sf -o /dev/null http://127.0.0.1:$PV/api/config && echo "demo stack up: http://127.0.0.1:$PV/ (data $DATA)" ;;
  stop)
    for f in /tmp/r0t-pv$S.pid /tmp/r0t-gw$S.pid; do [ -f $f ] && kill "$(cat $f)" 2>/dev/null || true; rm -f $f; done ;;
esac
