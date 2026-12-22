#!/usr/bin/env bash
# U-codes: credit codes for the owner. Examples:
#   tools/make-code.sh 200 --note "for Ana"          one use, 30 days
#   tools/make-code.sh 100 --uses 10 --days 7
#   tools/make-code.sh --list
#   tools/make-code.sh --revoke <id from --list>
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=dist/tools/make-code.mjs
if [ ! -f "$OUT" ] || [ tools/make-code.ts -nt "$OUT" ] || [ packages/gateway/src/creditCodes.ts -nt "$OUT" ]; then
  node scripts/bundle-node.mjs tools/make-code.ts "$OUT" >/dev/null
fi
exec node "$OUT" "$@"
