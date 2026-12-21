#!/bin/bash
# Runs browser tests side by side against a running stack and fails when one fails.
# Usage: scripts/browser-tests.sh <app url> <test>[:VAR=value[,VAR=value]] ...      e.g. a11y chatsafe:R0_BROWSER=webkit
# JOBS (default 4) tests at once; put the longest first. Output of each: /tmp/r0bt/<port>/<test>.log
set -uo pipefail
cd "$(dirname "$0")/.."
U=$1; shift
OUT=/tmp/r0bt/$(echo "$U" | grep -oE ':[0-9]+' | tr -d :); mkdir -p "$OUT"; export U OUT
one() {
  t=${1%%:*}; env=(); [[ $1 == *:* ]] && IFS=, read -ra env <<<"${1#*:}"
  n=$(echo "$1" | tr -c 'A-Za-z0-9\n' '-'); d=$OUT/$n; mkdir -p "$d"; s=$(date +%s)
  [ "$t" = smoke ] && a=$d/smoke.png || a=$d
  if [ -f "tests/browser/$t.mjs" ] && timeout 240 env ${env[@]+"${env[@]}"} node "tests/browser/$t.mjs" "$U" "$a" >"$d.log" 2>&1; then echo "PASS $1 $(($(date +%s) - s))s"; else echo "FAIL $1 $(($(date +%s) - s))s"; tail -c 700 "$d.log" 2>/dev/null; exit 1; fi
}
export -f one
printf '%s\n' "$@" | xargs -P"${JOBS:-4}" -I{} bash -c 'one {}' && echo "all $# passed" || { echo "SOME FAILED"; exit 1; }
