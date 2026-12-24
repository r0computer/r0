#!/bin/bash
# SA-rollback: would a rollback come back up? scripts/rollback-drill.sh [release dir ...] (default: the newest snapshot)
# Each snapshot's gateway runs where rollback.sh puts it (dist/gateway/, so it loads today's node_modules) on a COPY of
# today's .data, then today's gateway runs on what the old one left (rolling forward again). Port 127.0.0.1:18899 only,
# empty secrets dir (no provider key, no chain key: no model request, no transaction), no anchoring, no deploy check.
# Fails when a gateway does not answer health, config, status and receipts/batches with 200, when it logs a missing
# package, or when a data file disappears or the key log loses or changes an entry.
set -euo pipefail
cd "$(dirname "$0")/.."
G=$PWD/dist/gateway; PORT=18899
[ $# -gt 0 ] || set -- "$(ls -1dt "$HOME"/work/releases/*/ | head -1)"
if (exec 3<>/dev/tcp/127.0.0.1/$PORT) 2>/dev/null; then echo "rollback drill: port $PORT is in use" >&2; exit 1; fi
D=$(mktemp -d /tmp/r0-rbdrill.XXXXXX); chmod 700 "$D"; mkdir -p "$D/sec" "$D/none" "$D/proof"
cp -a .data "$D/data"
PID=""; cleanup() { [ -n "$PID" ] && kill "$PID" 2>/dev/null || true; rm -f "$G/rbdrill-old.mjs"; rm -rf "$D"; }
trap cleanup EXIT
(cd "$D/data" && find . -type f | sort) > "$D/files-before"
cp "$D/data/keylog.json" "$D/keylog-before.json" 2>/dev/null || echo '{"entries":[]}' > "$D/keylog-before.json"
FAIL=0
run() { # $1 server file, $2 label
  R0_SECRETS=$D/sec R0_DATA=$D/data R0_DEPLOYMENTS=$D/none R0_AUTO_DEPLOY=0 R0_PROOF_DIR=$D/proof R0_ANCHOR_MS=99999999 \
    R0_SHIELDED_DAILY_FILE=$D/todo.md PORT=$PORT R0_LIST_AMD=1 R0_SHIELDED=1 R0_SHIELDED_TRIAL=1 \
    setsid nohup sh -c 'echo $$ > "$0"; exec node "$1"' "$D/pid" "$1" > "$D/log" 2>&1 < /dev/null &
  sleep 0.3; PID=$(cat "$D/pid")
  for i in $(seq 1 900); do curl -sf -o /dev/null "http://127.0.0.1:$PORT/health" && break; kill -0 "$PID" 2>/dev/null || break; sleep 0.2; done
  local out="" bad=0
  for p in health config status receipts/batches; do c=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:$PORT/$p" || true); out="$out $p=$c"; [ "$c" = 200 ] || bad=1; done
  kill "$PID" 2>/dev/null || true; for i in $(seq 1 50); do kill -0 "$PID" 2>/dev/null || break; sleep 0.1; done; PID=""
  if grep -q "ERR_MODULE_NOT_FOUND\|Cannot find package" "$D/log"; then bad=1; out="$out (missing package: $(grep -o "Cannot find package '[^']*'" "$D/log" | head -1))"; fi
  [ $bad = 0 ] && echo "rollback drill: $2 ok:$out" || { echo "ROLLBACK DRILL FAILED: $2:$out"; tail -5 "$D/log"; FAIL=1; }
}
for REL in "$@"; do
  test -f "$REL/gateway/server.mjs" || { echo "ROLLBACK DRILL FAILED: no gateway in $REL"; FAIL=1; continue; }
  cp "$REL/gateway/server.mjs" "$G/rbdrill-old.mjs"
  run "$G/rbdrill-old.mjs" "gateway of $(basename "$REL")"
  rm -f "$G/rbdrill-old.mjs"
done
run "$G/server.mjs" "today's gateway after it"
(cd "$D/data" && find . -type f | sort) > "$D/files-after"
gone=$(comm -23 "$D/files-before" "$D/files-after" | tr '\n' ' ')
[ -z "$gone" ] || { echo "ROLLBACK DRILL FAILED: data files gone: $gone"; FAIL=1; }
# the key log is append-only: every entry from before is still there, unchanged and in order (new keys come from the empty secrets dir)
node -e '
const fs=require("fs"),[a,b]=process.argv.slice(1).map(f=>JSON.parse(fs.readFileSync(f,"utf8")).entries||[]);
const ok=a.every((e,i)=>JSON.stringify(e)===JSON.stringify(b[i]));
console.log(ok?`rollback drill: key log kept its ${a.length} entries`:"ROLLBACK DRILL FAILED: key log entries changed or lost"); process.exit(ok?0:1)' \
  "$D/keylog-before.json" "$D/data/keylog.json" || FAIL=1
exit $FAIL
