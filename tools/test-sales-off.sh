#!/usr/bin/env bash
# SEC-self: stop every test-network (Base Sepolia) credit purchase at once. Takes effect on the next purchase, no restart
# needed; nothing is signed or settled while the file exists. To allow sales again: tools/test-sales-off.sh --reopen
#   tools/test-sales-off.sh "reason"   stop
#   tools/test-sales-off.sh --status   show whether sales are stopped
#   tools/test-sales-off.sh --reopen   remove the stop file
set -euo pipefail
F="${R0_DATA:-$HOME/work/chat/.data}/test-sales-off"
case "${1:-}" in
  --status) if [ -f "$F" ]; then echo "stopped: $(head -1 "$F")"; else echo "not stopped"; fi; exit 0 ;;
  --reopen) rm -f "$F"; echo "test-network purchases open again"; exit 0 ;;
esac
mkdir -p "$(dirname "$F")"
umask 077
[ -f "$F" ] || printf '%s\n%s\n' "${1:-stopped by hand}" "$(date -u +%FT%TZ)" > "$F"
echo "test-network purchases stopped: $(head -1 "$F")"
