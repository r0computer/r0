#!/bin/bash
# Publishes the PWA to /var/www/r0-app and (re)starts the gateway with pm2.
set -euo pipefail
cd "$(dirname "$0")/.."
# Review 105a: the log audit checks only what the gateway writes from this deploy on.
LOGDIR="$HOME/.pm2/logs"; count() { { wc -l < "$1"; } 2>/dev/null || echo 0; }
AUDIT_FROM="$(count "$LOGDIR/r0-gateway-out.log"),$(count "$LOGDIR/r0-gateway-error.log")"
test -f packages/app/dist/index.html
# The web server sends .mjs as application/octet-stream; browsers refuse that for module scripts and workers.
if find packages/app/dist -name '*.mjs' | grep -q .; then echo "refusing to deploy: .mjs files in dist (served with the wrong MIME type):"; find packages/app/dist -name '*.mjs'; exit 1; fi
# Keep the currently deployed build for rollback: ~/work/releases/<utc-time>/{app,gateway}. Restore with scripts/rollback.sh <dir>.
REL="$HOME/work/releases/$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$REL/gateway"
rsync -a /var/www/r0-app/ "$REL/app/"
cp -p dist/gateway/server.mjs.deployed "$REL/gateway/server.mjs" 2>/dev/null || true
# SA-rollback: name what the snapshot holds (until 2026-12-24 a file 'prev-commit' held the commit being deployed instead).
{ node -e "const m=require('/var/www/r0-app/build-manifest.json');console.log('app '+m.commit+(m.dirty?'+changes':'')+' root '+m.root)" 2>/dev/null || echo "app unknown"
  echo "gateway $(cat dist/gateway/server.mjs.deployed.commit 2>/dev/null || echo unknown)"; } > "$REL/contents"
# The pages of the other hosts (their script files are never deleted, so the old pages still find theirs).
# Not the proof host's batches*.json: the gateway writes those, a rollback must not take them back.
for p in r0-proof:index.html r0-proof:check/index.html r0-api-home:index.html r0-agents:index.html r0-agents:blackbox/index.html r0-agents:agent.md r0-agents:llms.txt; do
  f="/var/www/${p%%:*}/${p#*:}"; if [ -f "$f" ]; then install -D -p -m 644 "$f" "$REL/pages/${p%%:*}/${p#*:}"; fi
done
ls -1dt "$HOME"/work/releases/2[0-9][0-9][0-9][01][0-9][0-3][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z/ | tail -n +11 | xargs -r rm -rf   # keep the last 10 deploys; other folders there (site snapshots, old downloads) stay
cp -p dist/gateway/server.mjs dist/gateway/server.mjs.deployed
git rev-parse HEAD > dist/gateway/server.mjs.deployed.commit 2>/dev/null || echo unknown > dist/gateway/server.mjs.deployed.commit
# top-level folders whose names start with _ are the owner's previews: never part of a build, kept as they are
rsync -a --delete --filter='P /_*/' packages/app/dist/ /var/www/r0-app/
# X1: the Proof Explorer. New files first, the page last; older script files stay for pages that are open.
if [ -d /var/www/r0-proof ] && [ -f packages/proof/dist/index.html ]; then
  rsync -a --exclude index.html packages/proof/dist/ /var/www/r0-proof/ && for p in check/index.html index.html; do cp packages/proof/dist/$p /var/www/r0-proof/.page.new && mv -f /var/www/r0-proof/.page.new /var/www/r0-proof/$p; done   # each swapped in one step
fi
# X3-home: the home page of api.r0.computer (index.html and /assets/ only), the page last here too.
if [ -d /var/www/r0-api-home ] && [ -f packages/apihome/dist/index.html ]; then
  rsync -a packages/apihome/dist/assets/ /var/www/r0-api-home/assets/ && cp packages/apihome/dist/index.html /var/www/r0-api-home/.page.new && mv -f /var/www/r0-api-home/.page.new /var/www/r0-api-home/index.html
fi
# X7: agents.r0.computer (index.html, /assets/, /agent.md, /llms.txt), the page last.
if [ -d /var/www/r0-agents ] && [ -f packages/agents/dist/index.html ]; then
  mkdir -p /var/www/r0-agents/blackbox && cp packages/agents/dist/blackbox/third-party-licenses.txt /var/www/r0-agents/blackbox/
  rsync -a packages/agents/dist/assets/ /var/www/r0-agents/assets/ && for f in agent.md llms.txt blackbox/index.html index.html; do cp packages/agents/dist/$f /var/www/r0-agents/.page.new && mv -f /var/www/r0-agents/.page.new /var/www/r0-agents/$f; done
fi
if pm2 describe r0-gateway >/dev/null 2>&1; then pm2 reload ecosystem.config.cjs --update-env; else pm2 start ecosystem.config.cjs; fi
pm2 save >/dev/null
# The gateway answers at once when its saved model lists are recent; without them it first checks every model, which has
# taken more than 30 seconds. Wait for that, and say how long r0 was away.
T0=$(date +%s%N)
for i in $(seq 1 1800); do curl -sf http://127.0.0.1:8787/health >/dev/null && break; sleep 0.1; done
curl -sf http://127.0.0.1:8787/health && echo
echo "gateway away after the restart: $(( ($(date +%s%N) - T0) / 1000000 )) ms"
code=$(curl -s -o /dev/null -w '%{http_code}' https://app.r0.computer/api/config)
echo "public /api/config: $code"; test "$code" = 200
# Item 104: the live gateway logs keep r0's logging promise (content-free records only). Loud, but never undoes a deploy.
node scripts/log-audit.mjs --from "$AUDIT_FROM" || echo "LOG AUDIT FOUND PROBLEMS: check the gateway logs now"
# Item 117: the live page contacts only its own origin, sets no cookie and sends no chat text in the clear (no message sent).
# Review 120: no stale result file, and the run's own output is kept for the reason of a failure.
# It runs beside the steps below (they do not depend on it); its verdict is printed at the end.
rm -rf /tmp/r0-tracking-prod && mkdir -p /tmp/r0-tracking-prod
(timeout 300 node tests/browser/tracking.mjs https://app.r0.computer/ /tmp/r0-tracking-prod --no-send > /tmp/r0-tracking-prod/run.log 2>&1 && echo "tracking check: ok" || echo "TRACKING CHECK FAILED: see /tmp/r0-tracking-prod/run.log") > /tmp/r0-tracking-prod/verdict 2>&1 &
TRACKING=$!
# Testnet: deploys the contracts by itself once the key is funded (the gateway also checks every hour). Never fails the deploy.
node dist/gateway/testnet-deploy.mjs || true
# Publish this build's root hash (docs: Verify this app) when it is new.
SITE="$HOME/work/site"
if [ -d "$SITE" ]; then
  node -e "
const fs = require('fs'); const f = '$SITE/app-builds.json';
const m = require('./packages/app/dist/build-manifest.json');
const list = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : [];
if (!list.length || list[list.length - 1].root !== m.root) {
  list.push({ at: new Date().toISOString().slice(0, 16).replace('T', ' '), root: m.root, commit: m.commit + (m.dirty ? '+changes' : '') });
  fs.writeFileSync(f, JSON.stringify(list, null, 1) + '\n');
}
console.log('published build root ' + m.root);"
  (cd "$SITE" && python3 tools/build_docs.py > /dev/null && rsync -a staging/r0-docs/ /var/www/r0-docs/)
fi
# The relay and the command line as single downloadable files (docs: Run a relay, Command line). Review 105a: a file
# is published only if its SHA-256 is a download entry in the running gateway's public key log (logged at start).
publish() {
  local src=$1 name=$2 dir=/var/www/r0-docs/downloads
  mkdir -p "$dir"
  cp "$src" "$dir/.$name.tmp"
  local h; h=$(sha256sum "$dir/.$name.tmp" | cut -d' ' -f1)
  local rc=0; node scripts/keylog-download.mjs "$h" >/dev/null || rc=$?   # every page of the log (item 109)
  if [ "$rc" = 0 ]; then
    mv "$dir/.$name.tmp" "$dir/$name"
    (cd "$dir" && sha256sum "$name" > "$name.sha256")
    echo "published $name ($h, in the key log)"
  else
    rm -f "$dir/.$name.tmp"
    if [ "$rc" = 1 ]; then echo "NOT PUBLISHED: $name ($h) is not in the key log; the previous file stays"
    else echo "NOT PUBLISHED: $name: the key log could not be read; the previous file stays"; fi
  fi
}
if [ -f dist/relay/r0-relay.mjs ]; then publish dist/relay/r0-relay.mjs r0-relay.mjs; fi
if [ -f dist/cli/r0.mjs ]; then
  publish dist/cli/r0.mjs r0.mjs
  cp dist/cli/r0.mjs.LICENSES.txt /var/www/r0-docs/downloads/r0.mjs.LICENSES.txt
fi
if [ -f dist/cli/r0-browser.mjs ]; then
  publish dist/cli/r0-browser.mjs r0-browser.mjs
  cp dist/cli/r0-browser.mjs.LICENSES.txt /var/www/r0-docs/downloads/r0-browser.mjs.LICENSES.txt
fi
# Review 110: rebuild this commit's downloads in a clean worktree and compare with the key log (only for a clean tree:
# uncommitted changes are not in the commit). Loud, but never undoes a deploy.
if git diff --quiet HEAD -- 2>/dev/null; then scripts/rebuild-download.sh HEAD || echo "REBUILD CHECK FAILED: the downloads do not rebuild from this commit"
else echo "rebuild check skipped: uncommitted changes"; fi
wait "$TRACKING" || true
cat /tmp/r0-tracking-prod/verdict
