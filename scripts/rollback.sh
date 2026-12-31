#!/bin/bash
# Restores a release snapshot made by deploy.sh: scripts/rollback.sh ~/work/releases/<time>
# Restores the app, the gateway and (snapshots from 2026-12-24 on) the pages of the proof, api and agents hosts.
# Data the gateway writes (.data, the proof host's batches*.json) is never taken back: tools/rollback-drill.sh checks
# that the older gateways still read today's data.
set -euo pipefail
cd "$(dirname "$0")/.."
REL="${1:?usage: rollback.sh <release dir>}"
test -f "$REL/app/index.html"
[ -f "$REL/contents" ] && cat "$REL/contents" || echo "(older snapshot: its app commit is in app/build-manifest.json; its 'prev-commit' file names the build deployed after it, not this one)"
ROOT=$(node -e "console.log(require('$(realpath "$REL")/app/build-manifest.json').root)")
# /_*/ (the rooms pages, the owner's folders such as _rooms/made.json) are not part of the app build: deploy.sh leaves
# them alone, so a rollback does too (it once would have put back their state from the day of the snapshot)
rsync -a --delete --filter='P /_*/' --exclude='/_*/' "$REL/app/" /var/www/r0-app/
if test -f "$REL/gateway/server.mjs"; then cp -p "$REL/gateway/server.mjs" dist/gateway/server.mjs; cp -p dist/gateway/server.mjs dist/gateway/server.mjs.deployed
  sed -n 's/^gateway //p' "$REL/contents" 2>/dev/null > dist/gateway/server.mjs.deployed.commit || true; fi
if [ -d "$REL/pages" ]; then
  (cd "$REL/pages" && find . -type f) | while read -r f; do
    dst="/var/www/${f#./}"; [ -d "$(dirname "$dst")" ] || continue
    cp "$REL/pages/$f" "$dst.new" && mv -f "$dst.new" "$dst"   # each page swapped in one step
  done
fi
pm2 reload ecosystem.config.cjs --update-env; pm2 save >/dev/null
for i in $(seq 1 600); do curl -sf -o /dev/null http://127.0.0.1:8787/health && break; sleep 0.1; done
curl -sf http://127.0.0.1:8787/health && echo
code=$(curl -s -o /dev/null -w '%{http_code}' https://app.r0.computer/api/config); echo "public /api/config: $code"
# "Verify this app" can only match the restored build when its root was published.
grep -q "$ROOT" "$HOME/work/site/app-builds.json" 2>/dev/null && echo "restored root ${ROOT:0:8} is in the published list" \
  || echo "WARNING: restored root ${ROOT:0:8} is not in site/app-builds.json; Verify this app will not match it"
test "$code" = 200
