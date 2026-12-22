#!/usr/bin/env bash
# S1-open: close the free Shielded trial at once (the app stops offering it at its next config read; no new trial
# messages are handed out or answered). No restart needed. Invited users and bought Shielded credits are not affected.
#   tools/trial-off.sh "reason"      close the trial
#   tools/trial-off.sh --status      show whether it is closed
#   tools/trial-off.sh --reopen      open it again (it also needs R0_SHIELDED_TRIAL=1, set in ecosystem.config.cjs)
set -euo pipefail
F="${R0_DATA:-$HOME/work/chat/.data}/shielded-trial-off"
case "${1:-}" in
  --status) if [ -f "$F" ]; then echo "closed: $(head -1 "$F") ($(sed -n 2p "$F"))"; else echo "open (if R0_SHIELDED_TRIAL=1)"; fi ;;
  --reopen) rm -f "$F"; echo "trial open again" ;;
  *) mkdir -p "$(dirname "$F")"; umask 077; [ -f "$F" ] || printf '%s\n%s\n' "${1:-closed by hand}" "$(date -u +%FT%TZ)" > "$F"; echo "free Shielded trial closed: $(head -1 "$F")" ;;
esac
