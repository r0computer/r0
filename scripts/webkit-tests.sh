#!/bin/bash
# U-safari: browser tests in WebKit (the engine of every iPhone browser), iPhone profile and desktop, on a running demo
# stack. Usage: scripts/webkit-tests.sh [app url, default http://127.0.0.1:14173/]. Exit 1 if any test fails.
# Prod check (no message): R0_BROWSER=webkit R0_DEVICE=iphone node tests/browser/webkit.mjs https://app.r0.computer/ /tmp/r0t --no-send
cd "$(dirname "$0")/.."
U=${1:-http://127.0.0.1:14173/}; O=/tmp/r0t-webkit; mkdir -p $O; fail=0
run() { local dev=$1; shift; if R0_BROWSER=webkit R0_DEVICE=$dev timeout 600 node tests/browser/"$@" >$O/$1-$dev.log 2>&1; then echo "ok   webkit ${dev:-desktop} $1"; else echo "FAIL webkit ${dev:-desktop} $1 (log $O/$1-$dev.log)"; fail=1; fi; }
for t in webkit.mjs smoke.mjs ios390.mjs images.mjs privacy.mjs atrest.mjs wallet-vault.mjs integrity.mjs compare.mjs guard.mjs backup.mjs a11y.mjs composer.mjs dismiss.mjs explain.mjs select.mjs; do
  if [ $t = smoke.mjs ]; then run iphone $t $U $O/smoke.png; else run iphone $t $U $O; fi
done
for t in webkit.mjs mobile360.mjs composer.mjs; do run "" $t $U $O; done
exit $fail
