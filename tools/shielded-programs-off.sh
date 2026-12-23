#!/usr/bin/env bash
# S1-dev: close Shielded for programs (SDK, local endpoint, r0 code) at once: no program tickets are handed out and no
# program message is answered, from the next request on. No restart needed. The app (invited users, bought Shielded
# credits, the free trial) is not affected.
#   tools/shielded-programs-off.sh "reason"    close it
#   tools/shielded-programs-off.sh --status    show whether it is closed
#   tools/shielded-programs-off.sh --reopen    open it again (it also needs R0_SHIELDED_PROGRAMS=1 in ecosystem.config.cjs)
set -euo pipefail
F="${R0_DATA:-$HOME/work/chat/.data}/shielded-programs-off"
case "${1:-}" in
  --status) if [ -f "$F" ]; then echo "closed: $(head -1 "$F") ($(sed -n 2p "$F"))"; else echo "open (if R0_SHIELDED_PROGRAMS=1)"; fi ;;
  --reopen) rm -f "$F"; echo "Shielded for programs open again" ;;
  *) mkdir -p "$(dirname "$F")"; umask 077; [ -f "$F" ] || printf '%s\n%s\n' "${1:-closed by hand}" "$(date -u +%FT%TZ)" > "$F"; echo "Shielded for programs closed: $(head -1 "$F")" ;;
esac
