#!/usr/bin/env bash
# Prints the compose hash the enclave binds into its quotes. Publish it (docs + app config) before deploying.
set -euo pipefail
cd "$(dirname "$0")/.."
if grep -q 'PIN-ME' docker-compose.yml; then echo "refusing: docker-compose.yml still has PIN-ME placeholders (run scripts/pin.sh)" >&2; exit 1; fi
sha256sum docker-compose.yml | cut -d' ' -f1
