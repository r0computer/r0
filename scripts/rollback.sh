#!/bin/bash
# Restores a release snapshot made by deploy.sh: scripts/rollback.sh ~/work/releases/<time>
set -euo pipefail
cd "$(dirname "$0")/.."
REL="${1:?usage: rollback.sh <release dir>}"
test -f "$REL/app/index.html"
rsync -a --delete "$REL/app/" /var/www/r0-app/
if test -f "$REL/gateway/server.mjs"; then cp -p "$REL/gateway/server.mjs" dist/gateway/server.mjs; cp -p dist/gateway/server.mjs dist/gateway/server.mjs.deployed; fi
pm2 reload ecosystem.config.cjs --update-env; pm2 save >/dev/null
sleep 3; curl -sf http://127.0.0.1:8787/health && echo
