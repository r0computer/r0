#!/bin/bash
# Fails if any gateway log contains the given marker text (run after sending a message containing it).
marker="${1:-keep this secret}"
logs=$(ls ~/.pm2/logs/r0-gateway-*.log 2>/dev/null)
[ -z "$logs" ] && { echo "no pm2 logs found"; exit 1; }
if grep -qiF "$marker" $logs ~/work/chat/.data/* 2>/dev/null; then echo "FAIL: marker found in logs/data"; exit 1; fi
if grep -qE '"(ip|prompt|content|messages)"' $logs; then echo "FAIL: suspicious field in logs"; exit 1; fi
echo "OK: $(cat $logs | wc -l) log lines, no content marker, no IP/content fields"
