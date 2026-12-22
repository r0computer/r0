#!/usr/bin/env bash
# MAIN2: stop every Base mainnet credit purchase at once. Takes effect on the next purchase, no restart needed; nothing
# is signed or settled while the file exists. To allow sales again, remove the file and restart the gateway.
#   tools/main2-off.sh "reason"      stop
#   tools/main2-off.sh --status      show whether sales are stopped
set -euo pipefail
F="${R0_DATA:-$HOME/work/chat/.data}/main2-off"
if [ "${1:-}" = "--status" ]; then if [ -f "$F" ]; then echo "stopped: $(head -1 "$F")"; else echo "not stopped (sales also need R0_MAIN2=1 and the owner's MAIN2 GO)"; fi; exit 0; fi
mkdir -p "$(dirname "$F")"
umask 077
[ -f "$F" ] || printf '%s\n%s\n' "${1:-stopped by hand}" "$(date -u +%FT%TZ)" > "$F"
echo "mainnet purchases stopped: $(head -1 "$F")"
