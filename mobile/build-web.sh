#!/usr/bin/env bash
# Builds the PWA with bundled assets for the native wrapper. The API stays remote (gateway via nginx).
set -euo pipefail
cd "$(dirname "$0")"
API="${VITE_R0_API:-https://app.r0.computer/api}"
( cd ../packages/app && VITE_R0_API="$API" R0_OUT_DIR="$PWD/../../mobile/www" npx vite build )
